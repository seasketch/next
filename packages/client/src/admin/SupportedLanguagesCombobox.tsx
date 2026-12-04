import React, { useMemo, useRef, useState } from "react";
import { useCombobox, useMultipleSelection } from "downshift";
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  size,
  useFloating,
} from "@floating-ui/react";
import Fuse from "fuse.js";
import clsx from "clsx";
import {
  CheckIcon,
  ChevronDownIcon,
  Cross2Icon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  PlusIcon,
} from "@radix-ui/react-icons";
import { useTranslation } from "react-i18next";
import { LangDetails } from "../lang/supported";
import MutationStateCheckmarkIndicator, {
  MutationIndicatorState,
} from "../components/MutationStateCheckmarkIndicator";

export const DEFAULT_LANGUAGE_CODE = "EN";

const RTL_LABEL = "RTL"; // eslint-disable-line i18next/no-literal-string

function RtlBadge() {
  return (
    <span className="inline-flex items-center text-[9px] font-semibold uppercase tracking-wider px-1 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/90 leading-none">
      {RTL_LABEL}
    </span>
  );
}

export function stripDiacritics(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function cleanLocalName(lang: LangDetails): string | undefined {
  if (!lang.localName) {
    return undefined;
  }
  const cleaned = lang.localName.replace(/[,\s]+$/, "").trim();
  if (!cleaned) {
    return undefined;
  }
  if (cleaned.toLowerCase() === lang.name.toLowerCase()) {
    return undefined;
  }
  return cleaned;
}

interface SearchableLanguage {
  lang: LangDetails;
  nameNorm: string;
  localNorm: string;
  codeNorm: string;
}

export function filterLanguages(
  list: LangDetails[],
  rawQuery: string
): LangDetails[] {
  const query = stripDiacritics(rawQuery.trim());
  if (!query) {
    return list;
  }

  const indexed: SearchableLanguage[] = list.map((lang) => ({
    lang,
    nameNorm: stripDiacritics(lang.name),
    localNorm: stripDiacritics(cleanLocalName(lang) || ""),
    codeNorm: stripDiacritics(lang.code),
  }));

  const scored: { lang: LangDetails; rank: number }[] = [];
  const matchedCodes = new Set<string>();

  for (const entry of indexed) {
    let rank = Infinity;
    if (entry.codeNorm === query) {
      rank = 0;
    } else if (entry.nameNorm === query || entry.localNorm === query) {
      rank = 1;
    } else if (
      entry.nameNorm.startsWith(query) ||
      entry.localNorm.startsWith(query)
    ) {
      rank = 2;
    } else if (entry.codeNorm.startsWith(query)) {
      rank = 3;
    } else if (
      entry.nameNorm.includes(query) ||
      entry.localNorm.includes(query)
    ) {
      rank = 4;
    } else if (query.length >= 2 && entry.codeNorm.includes(query)) {
      rank = 5;
    }

    if (rank < Infinity) {
      scored.push({ lang: entry.lang, rank });
      matchedCodes.add(entry.lang.code);
    }
  }

  scored.sort(
    (a, b) => a.rank - b.rank || a.lang.name.localeCompare(b.lang.name)
  );
  const directResults = scored.map((s) => s.lang);

  // Only invoke fuzzy typo tolerance on 3+ character queries so short prefixes stay crisp.
  if (query.length < 3) {
    return directResults;
  }

  const remaining = indexed.filter((entry) => !matchedCodes.has(entry.lang.code));
  if (remaining.length === 0) {
    return directResults;
  }

  const fuse = new Fuse(remaining, {
    keys: [
      { name: "nameNorm", weight: 0.6 },
      { name: "localNorm", weight: 0.3 },
      { name: "codeNorm", weight: 0.1 },
    ],
    threshold: 0.38,
    ignoreLocation: true,
    minMatchCharLength: 2,
  });

  const fuzzyResults = fuse.search(query).map((r) => r.item.lang);
  return [...directResults, ...fuzzyResults];
}

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const trimmed = stripDiacritics(query.trim());
  if (!trimmed) {
    return <>{text}</>;
  }

  // Map each character index in the diacritic-stripped string back to original UTF-16 code units.
  const chars = Array.from(text);
  let normalized = "";
  const normToOrigStart: number[] = [];
  const normToOrigEnd: number[] = [];
  let offsetUtf16 = 0;

  for (const ch of chars) {
    const chLen = ch.length;
    const stripped = stripDiacritics(ch);
    for (let i = 0; i < stripped.length; i++) {
      normToOrigStart.push(offsetUtf16);
      normToOrigEnd.push(offsetUtf16 + chLen);
    }
    normalized += stripped;
    offsetUtf16 += chLen;
  }

  const matchIndex = normalized.indexOf(trimmed);
  if (matchIndex === -1) {
    return <>{text}</>;
  }

  const startOrig = normToOrigStart[matchIndex];
  const endOrig = normToOrigEnd[matchIndex + trimmed.length - 1];
  if (startOrig === undefined || endOrig === undefined) {
    return <>{text}</>;
  }

  return (
    <>
      {text.slice(0, startOrig)}
      <mark className="bg-amber-200/75 text-inherit rounded-[2px] font-semibold">
        {text.slice(startOrig, endOrig)}
      </mark>
      {text.slice(endOrig)}
    </>
  );
}

export interface SupportedLanguagesComboboxProps {
  languages: LangDetails[];
  enabledCodes: string[];
  onAdd: (code: string) => void;
  onRemove: (code: string) => void;
  disabled?: boolean;
  saveState?: MutationIndicatorState;
  error?: string;
}

export default function SupportedLanguagesCombobox({
  languages,
  enabledCodes,
  onAdd,
  onRemove,
  disabled = false,
  saveState = "NONE",
  error,
}: SupportedLanguagesComboboxProps) {
  const { t } = useTranslation("admin");
  const [inputValue, setInputValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const languagesByCode = useMemo(() => {
    const map = new Map<string, LangDetails>();
    for (const lang of languages) {
      map.set(lang.code, lang);
    }
    return map;
  }, [languages]);

  const defaultLanguage = useMemo(() => {
    return (
      languagesByCode.get(DEFAULT_LANGUAGE_CODE) || {
        name: "English", // eslint-disable-line i18next/no-literal-string
        localName: "English", // eslint-disable-line i18next/no-literal-string
        code: DEFAULT_LANGUAGE_CODE,
      }
    );
  }, [languagesByCode]);

  // Preserve insertion order for removable enabled chips so newly added languages
  // appear right beside the input cursor and Backspace undoes the most recent addition.
  const removableSelectedLanguages = useMemo(() => {
    const seen = new Set<string>([DEFAULT_LANGUAGE_CODE]);
    const selected: LangDetails[] = [];
    for (const code of enabledCodes) {
      if (seen.has(code)) {
        continue;
      }
      const lang = languagesByCode.get(code);
      if (lang) {
        seen.add(code);
        selected.push(lang);
      }
    }
    return selected;
  }, [enabledCodes, languagesByCode]);

  const enabledCodeSet = useMemo(() => {
    const set = new Set<string>([DEFAULT_LANGUAGE_CODE]);
    for (const lang of removableSelectedLanguages) {
      set.add(lang.code);
    }
    return set;
  }, [removableSelectedLanguages]);

  const availableLanguages = useMemo(() => {
    return languages.filter((lang) => !enabledCodeSet.has(lang.code));
  }, [languages, enabledCodeSet]);

  const filteredAvailable = useMemo(() => {
    return filterLanguages(availableLanguages, inputValue);
  }, [availableLanguages, inputValue]);

  const alreadyEnabledMatches = useMemo(() => {
    if (!inputValue.trim()) {
      return [];
    }
    const enabledList = [defaultLanguage, ...removableSelectedLanguages];
    return filterLanguages(enabledList, inputValue);
  }, [defaultLanguage, removableSelectedLanguages, inputValue]);

  const {
    getSelectedItemProps,
    getDropdownProps,
    activeIndex,
    setActiveIndex,
  } = useMultipleSelection<LangDetails>({
    selectedItems: removableSelectedLanguages,
    itemToString: (item) => (item ? item.name : ""),
    onStateChange({ type, selectedItems: nextSelected }) {
      if (
        type ===
          useMultipleSelection.stateChangeTypes.SelectedItemKeyDownBackspace ||
        type ===
          useMultipleSelection.stateChangeTypes.SelectedItemKeyDownDelete ||
        type === useMultipleSelection.stateChangeTypes.DropdownKeyDownBackspace
      ) {
        const nextCodes = new Set((nextSelected || []).map((l) => l.code));
        for (const lang of removableSelectedLanguages) {
          if (!nextCodes.has(lang.code)) {
            onRemove(lang.code);
          }
        }
      }
    },
  });

  const {
    isOpen,
    getToggleButtonProps,
    getLabelProps,
    getMenuProps,
    getInputProps,
    getComboboxProps,
    highlightedIndex,
    setHighlightedIndex,
    getItemProps,
    openMenu,
    closeMenu,
  } = useCombobox<LangDetails>({
    items: filteredAvailable,
    inputValue,
    itemToString: (item) => (item ? item.name : ""),
    selectedItem: null,
    defaultHighlightedIndex: 0,
    stateReducer(state, actionAndChanges) {
      const { changes, type } = actionAndChanges;
      switch (type) {
        case useCombobox.stateChangeTypes.InputKeyDownEnter:
        case useCombobox.stateChangeTypes.ItemClick:
          return {
            ...changes,
            isOpen: true,
            highlightedIndex: 0,
            inputValue: "",
          };
        case useCombobox.stateChangeTypes.FunctionOpenMenu:
        case useCombobox.stateChangeTypes.ToggleButtonClick:
          return {
            ...changes,
            highlightedIndex: changes.isOpen ? 0 : -1,
          };
        case useCombobox.stateChangeTypes.InputBlur:
          return {
            ...changes,
            isOpen: false,
            inputValue: "",
          };
        default:
          return changes;
      }
    },
    onStateChange({ inputValue: nextInput, type, selectedItem }) {
      switch (type) {
        case useCombobox.stateChangeTypes.InputChange:
          setInputValue(nextInput || "");
          setActiveIndex(-1);
          setHighlightedIndex(0);
          break;
        case useCombobox.stateChangeTypes.InputKeyDownEnter:
        case useCombobox.stateChangeTypes.ItemClick:
          if (selectedItem && !disabled) {
            onAdd(selectedItem.code);
            setInputValue("");
            setActiveIndex(-1);
            setHighlightedIndex(0);
          }
          break;
        case useCombobox.stateChangeTypes.InputKeyDownEscape:
          if (inputValue) {
            setInputValue("");
          } else {
            closeMenu();
          }
          break;
        case useCombobox.stateChangeTypes.InputBlur:
          setInputValue("");
          break;
        default:
          break;
      }
    },
  });

  const { x, y, strategy, refs } = useFloating({
    open: isOpen,
    placement: "bottom-start",
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(6),
      flip({ padding: 12 }),
      shift({ padding: 12 }),
      size({
        padding: 12,
        apply({ rects, availableHeight, elements }) {
          // eslint-disable-next-line i18next/no-literal-string
          elements.floating.style.width = `${rects.reference.width}px`;
          const maxHeight = Math.min(256, Math.max(160, availableHeight - 12));
          // eslint-disable-next-line i18next/no-literal-string
          elements.floating.style.maxHeight = `${maxHeight}px`;
        },
      }),
    ],
  });

  const enabledCount = 1 + removableSelectedLanguages.length;
  const totalCount = languages.length;
  const allEnabled = availableLanguages.length === 0;
  const trimmedQuery = inputValue.trim();

  const comboboxProps = getComboboxProps({
    ref: refs.setReference,
  });

  const inputProps = getInputProps({
    ...getDropdownProps({
      ref: inputRef,
      preventKeyAction: true,
    }),
    disabled,
    onFocus: () => {
      setActiveIndex(-1);
      if (!disabled && !isOpen) {
        openMenu();
        setHighlightedIndex(0);
      }
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (disabled) {
        return;
      }
      if (
        event.key === "Backspace" &&
        !inputValue &&
        removableSelectedLanguages.length > 0 &&
        activeIndex === -1
      ) {
        event.preventDefault();
        const last =
          removableSelectedLanguages[removableSelectedLanguages.length - 1];
        onRemove(last.code);
        return;
      }
      if (
        event.key === "ArrowLeft" &&
        !inputValue &&
        removableSelectedLanguages.length > 0 &&
        activeIndex === -1
      ) {
        event.preventDefault();
        setActiveIndex(removableSelectedLanguages.length - 1);
        return;
      }
      if (event.key === "Escape") {
        event.stopPropagation();
        if (inputValue) {
          setInputValue("");
        } else if (isOpen) {
          closeMenu();
        }
      }
    },
  });

  const menuProps = getMenuProps(
    {
      "aria-label": t("Available languages"),
    },
    { suppressRefError: true }
  );

  return (
    <div className="mt-4">
      <div className="flex items-center justify-between mb-1.5">
        <label
          {...getLabelProps()}
          className="block text-xs font-medium text-gray-700"
        >
          {t("Enabled languages")}
        </label>
        <div className="flex items-center gap-1.5">
          <span className="relative inline-flex items-center justify-center w-5 h-5">
            <MutationStateCheckmarkIndicator
              state={saveState}
              error={error}
            />
          </span>
          <span
            className="text-xs text-gray-500 tabular-nums"
            data-testid="enabled-languages-count"
          >
            {t("{{enabled}} of {{total}} enabled", {
              enabled: enabledCount,
              total: totalCount,
            })}
          </span>
        </div>
      </div>

      <div
        {...comboboxProps}
        onClick={(e) => {
          if (disabled) {
            return;
          }
          const target = e.target as HTMLElement;
          if (target.closest("button")) {
            return;
          }
          setActiveIndex(-1);
          inputRef.current?.focus();
          if (!isOpen) {
            openMenu();
            setHighlightedIndex(0);
          }
        }}
        className={clsx(
          "relative flex flex-wrap items-center gap-1.5 min-h-[44px] w-full rounded-md border bg-white pl-2.5 py-2 shadow-sm transition-colors cursor-text",
          inputValue && !disabled ? "pr-16" : "pr-9",
          disabled
            ? "bg-gray-50 border-gray-200 cursor-not-allowed opacity-75"
            : isOpen
            ? "border-primary-500 ring-2 ring-primary-500/20"
            : "border-gray-300 hover:border-gray-400 focus-within:border-primary-500 focus-within:ring-2 focus-within:ring-primary-500/20"
        )}
      >
        {/* Pinned default English chip */}
        <span
          title={t("English is always enabled as the default language.")}
          data-testid="language-chip-EN"
          className="inline-flex items-center gap-1.5 max-w-full rounded-md bg-gray-100 border border-gray-200/90 px-2 py-0.5 text-sm text-gray-700 select-none"
        >
          <LockClosedIcon
            className="w-3 h-3 text-gray-400 flex-shrink-0"
            aria-hidden="true"
          />
          <span className="font-medium truncate">{defaultLanguage.name}</span>
          <span className="text-[10px] font-mono uppercase tracking-wide text-gray-500 leading-none">
            {defaultLanguage.code}
          </span>
        </span>

        {/* Removable language chips */}
        {removableSelectedLanguages.map((lang, index) => {
          const isChipActive = activeIndex === index;
          return (
            <span
              key={lang.code}
              data-testid={`language-chip-${lang.code}`}
              {...getSelectedItemProps({
                selectedItem: lang,
                index,
                onKeyDown: (e: React.KeyboardEvent) => {
                  if (e.key === "Escape") {
                    setActiveIndex(-1);
                    inputRef.current?.focus();
                  }
                },
              })}
              className={clsx(
                "inline-flex items-center gap-1.5 max-w-full rounded-md border pl-2 pr-1 py-0.5 text-sm transition-colors outline-none select-none",
                isChipActive
                  ? "bg-blue-100 border-primary-500 text-primary-700 ring-2 ring-primary-500/30"
                  : "bg-blue-50/90 border-blue-200/90 text-primary-700 hover:border-blue-300"
              )}
            >
              <span className="font-medium truncate">{lang.name}</span>
              <span className="text-[10px] font-mono uppercase tracking-wide text-primary-600/80 leading-none">
                {lang.code}
              </span>
              {lang.rtl && <RtlBadge />}
              <button
                type="button"
                disabled={disabled}
                tabIndex={-1}
                aria-label={t("Remove {{language}}", { language: lang.name })}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!disabled) {
                    onRemove(lang.code);
                    setActiveIndex(-1);
                    inputRef.current?.focus();
                  }
                }}
                className="inline-flex items-center justify-center w-4 h-4 rounded text-primary-600/75 hover:bg-blue-200/70 hover:text-primary-900 focus:outline-none transition-colors disabled:opacity-40"
              >
                <Cross2Icon className="w-3 h-3" aria-hidden="true" />
              </button>
            </span>
          );
        })}

        {/* Inline search input */}
        <input
          {...inputProps}
          type="text"
          placeholder={
            allEnabled ? t("All languages enabled") : t("Add a language...")
          }
          className="flex-1 min-w-[140px] bg-transparent border-0 p-0.5 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-0"
        />

        {/* Right-side controls: clear query + dropdown chevron */}
        <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {inputValue && !disabled && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("Clear search")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                setInputValue("");
                setActiveIndex(-1);
                setHighlightedIndex(0);
                inputRef.current?.focus();
              }}
              className="p-1 rounded text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
            >
              <Cross2Icon className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            aria-label={
              isOpen ? t("Close language list") : t("Open language list")
            }
            {...getToggleButtonProps({
              onClick: () => {
                setActiveIndex(-1);
                if (!isOpen) {
                  setHighlightedIndex(0);
                  inputRef.current?.focus();
                }
              },
            })}
            className="p-1 rounded text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors disabled:opacity-40"
          >
            <ChevronDownIcon
              className={clsx(
                "w-4 h-4 transition-transform duration-150",
                isOpen && "rotate-180"
              )}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      <p className="mt-1.5 text-xs text-gray-500">
        {t(
          "Search by language name, native script, or ISO code. Press Backspace to remove the last language."
        )}
      </p>

      {error && (
        <div
          role="alert"
          className="mt-2 rounded-md bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700"
        >
          {error}
        </div>
      )}

      <FloatingPortal>
        <div
          ref={refs.setFloating}
          style={{
            position: strategy,
            top: y ?? 0,
            left: x ?? 0,
          }}
          className={clsx(
            "z-50 flex flex-col max-h-64 rounded-lg bg-white border border-gray-300/90 shadow-xl ring-1 ring-black/10 overflow-hidden",
            !isOpen && "hidden"
          )}
        >
          {isOpen && (
            <>
              {/* Sticky header bar (omitted on pure empty-search state to avoid redundant copy) */}
              {(filteredAvailable.length > 0 ||
                (allEnabled && !trimmedQuery) ||
                alreadyEnabledMatches.length > 0) && (
                <div className="flex items-center justify-between px-3 py-1.5 bg-gray-50 border-b border-gray-200/80 text-xs text-gray-500 flex-shrink-0">
                  {filteredAvailable.length > 0 ? (
                    <>
                      <span className="tabular-nums">
                        {trimmedQuery
                          ? t("{{count}} matching", {
                              count: filteredAvailable.length,
                            })
                          : t("{{count}} available", {
                              count: filteredAvailable.length,
                            })}
                      </span>
                      <span className="text-[11px] text-gray-400 hidden sm:inline">
                        {t("Enter to add")}
                      </span>
                    </>
                  ) : allEnabled && !trimmedQuery ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                      <CheckIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      {t("All {{total}} languages enabled", {
                        total: totalCount,
                      })}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                      <CheckIcon className="w-3.5 h-3.5" aria-hidden="true" />
                      {t("Already enabled")}
                    </span>
                  )}
                </div>
              )}

              {/* Scrollable results body */}
              <ul
                {...menuProps}
                className="overflow-y-auto flex-1 py-1 divide-y divide-gray-50 focus:outline-none"
              >
                {filteredAvailable.map((lang, index) => {
                  const isHighlighted = highlightedIndex === index;
                  const local = cleanLocalName(lang);
                  return (
                    <li
                      key={lang.code}
                      data-testid={`language-option-${lang.code}`}
                      {...getItemProps({
                        item: lang,
                        index,
                        onMouseDown: (e: React.MouseEvent) => {
                          // Prevent input blur before Downshift processes the click
                          e.preventDefault();
                        },
                      })}
                      className={clsx(
                        "flex items-center justify-between gap-3 px-3 py-1.5 cursor-pointer select-none transition-colors",
                        isHighlighted
                          ? "bg-blue-50/90 text-gray-900"
                          : "text-gray-800 hover:bg-gray-50"
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span
                            className={clsx(
                              "text-sm",
                              isHighlighted
                                ? "font-semibold text-primary-700"
                                : "font-medium text-gray-900"
                            )}
                          >
                            <HighlightMatch
                              text={lang.name}
                              query={inputValue}
                            />
                          </span>
                          {local && (
                            <span
                              dir={lang.rtl ? "rtl" : undefined}
                              className="text-xs text-gray-500 truncate"
                            >
                              <HighlightMatch text={local} query={inputValue} />
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {lang.rtl && <RtlBadge />}
                        <span
                          className={clsx(
                            "text-[11px] font-mono uppercase px-1.5 py-0.5 rounded",
                            isHighlighted
                              ? "bg-blue-100/80 text-primary-700"
                              : "bg-gray-100 text-gray-500"
                          )}
                        >
                          <HighlightMatch text={lang.code} query={inputValue} />
                        </span>
                        <PlusIcon
                          className={clsx(
                            "w-3.5 h-3.5 transition-opacity",
                            isHighlighted
                              ? "text-primary-600 opacity-100"
                              : "text-gray-400 opacity-40"
                          )}
                          aria-hidden="true"
                        />
                      </div>
                    </li>
                  );
                })}

                {/* Already-enabled matches when searching */}
                {alreadyEnabledMatches.length > 0 && (
                  <>
                    {filteredAvailable.length > 0 && (
                      <li
                        role="presentation"
                        className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400 bg-gray-50/70 select-none"
                      >
                        {t("Already enabled")}
                      </li>
                    )}
                    {alreadyEnabledMatches.map((lang) => {
                      const local = cleanLocalName(lang);
                      const isDefault = lang.code === DEFAULT_LANGUAGE_CODE;
                      return (
                        <li
                          key={`enabled-${lang.code}`}
                          role="presentation"
                          data-testid={`language-already-enabled-${lang.code}`}
                          className="flex items-center justify-between gap-3 px-3 py-1.5 bg-gray-50/40 text-gray-600"
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <CheckIcon
                              className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0"
                              aria-hidden="true"
                            />
                            <div className="flex items-baseline gap-2 min-w-0 flex-wrap">
                              <span className="text-sm font-medium text-gray-700">
                                <HighlightMatch
                                  text={lang.name}
                                  query={inputValue}
                                />
                              </span>
                              {local && (
                                <span
                                  dir={lang.rtl ? "rtl" : undefined}
                                  className="text-xs text-gray-400 truncate"
                                >
                                  <HighlightMatch
                                    text={local}
                                    query={inputValue}
                                  />
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            {lang.rtl && <RtlBadge />}
                            <span className="text-[11px] font-mono uppercase px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">
                              <HighlightMatch
                                text={lang.code}
                                query={inputValue}
                              />
                            </span>
                            {isDefault ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-gray-400">
                                <LockClosedIcon
                                  className="w-3 h-3"
                                  aria-hidden="true"
                                />
                                {t("Default")}
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={disabled}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (!disabled) {
                                    onRemove(lang.code);
                                    setInputValue("");
                                    setActiveIndex(-1);
                                    setHighlightedIndex(0);
                                    inputRef.current?.focus();
                                  }
                                }}
                                className="text-xs font-medium text-gray-600 bg-white border border-gray-200/90 hover:border-red-200 hover:text-red-600 hover:bg-red-50 px-2 py-0.5 rounded shadow-sm transition-colors"
                              >
                                {t("Remove")}
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </>
                )}

                {/* Empty search state */}
                {filteredAvailable.length === 0 &&
                  alreadyEnabledMatches.length === 0 &&
                  trimmedQuery && (
                    <li
                      role="presentation"
                      className="px-4 py-6 text-center text-sm text-gray-500"
                    >
                      <MagnifyingGlassIcon
                        className="w-5 h-5 mx-auto mb-1.5 text-gray-400"
                        aria-hidden="true"
                      />
                      <p>
                        {t('No languages match "{{query}}"', {
                          query: trimmedQuery,
                        })}
                      </p>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          setInputValue("");
                          setHighlightedIndex(0);
                          inputRef.current?.focus();
                        }}
                        className="mt-2 text-xs font-medium text-primary-600 hover:text-primary-700 hover:underline"
                      >
                        {t("Clear search")}
                      </button>
                    </li>
                  )}
              </ul>
            </>
          )}
        </div>
      </FloatingPortal>
    </div>
  );
}
