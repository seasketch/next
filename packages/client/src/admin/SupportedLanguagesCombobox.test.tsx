/* eslint-disable i18next/no-literal-string */
import React, { useState } from "react";
import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import languages from "../lang/supported";
import SupportedLanguagesCombobox, {
  cleanLocalName,
  filterLanguages,
} from "./SupportedLanguagesCombobox";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, string | number>) => {
      if (!opts) {
        return key;
      }
      return key.replace(/\{\{(\w+)\}\}/g, (_, k) =>
        opts[k] !== undefined ? String(opts[k]) : `{{${k}}}`
      );
    },
    i18n: { language: "en" },
  }),
}));

function StatefulCombobox({
  initialEnabled = [],
  onAddSpy,
  onRemoveSpy,
}: {
  initialEnabled?: string[];
  onAddSpy?: (code: string) => void;
  onRemoveSpy?: (code: string) => void;
}) {
  const [enabled, setEnabled] = useState<string[]>(initialEnabled);
  return (
    <SupportedLanguagesCombobox
      languages={languages}
      enabledCodes={enabled}
      onAdd={(code) => {
        onAddSpy?.(code);
        setEnabled((prev) => (prev.includes(code) ? prev : [...prev, code]));
      }}
      onRemove={(code) => {
        onRemoveSpy?.(code);
        setEnabled((prev) => prev.filter((c) => c !== code));
      }}
    />
  );
}

describe("SupportedLanguagesCombobox helpers", () => {
  test("cleanLocalName strips stray trailing commas and hides duplicate names", () => {
    const dhivehi = languages.find((l) => l.code === "dv")!;
    expect(cleanLocalName(dhivehi)).toBe("ދިވެހި");

    const samoan = languages.find((l) => l.code === "sm")!;
    expect(cleanLocalName(samoan)).toBeUndefined();

    const spanish = languages.find((l) => l.code === "es")!;
    expect(cleanLocalName(spanish)).toBe("Español");
  });

  test("filterLanguages prioritizes exact ISO codes, diacritic-insensitive native names, and fuzzy typos", () => {
    const esMatches = filterLanguages(languages, "es");
    expect(esMatches[0].code).toBe("es");

    const nativeMatches = filterLanguages(languages, "espanol");
    expect(nativeMatches[0].code).toBe("es");

    const maoriMatches = filterLanguages(languages, "te reo maori");
    expect(maoriMatches[0].code).toBe("mi");

    const fuzzyMatches = filterLanguages(languages, "fijain");
    expect(fuzzyMatches.some((l) => l.code === "fj")).toBe(true);
  });
});

describe("SupportedLanguagesCombobox component", () => {
  test("pins English as a non-removable default chip and displays enabled count", () => {
    render(<StatefulCombobox initialEnabled={["sm"]} />);

    const englishChip = screen.getByTestId("language-chip-EN");
    expect(englishChip).toHaveTextContent("English");
    expect(within(englishChip).queryByRole("button")).toBeNull();

    const samoanChip = screen.getByTestId("language-chip-sm");
    expect(samoanChip).toHaveTextContent("Samoan");
    expect(
      within(samoanChip).getByRole("button", { name: "Remove Samoan" })
    ).toBeInTheDocument();

    expect(screen.getByTestId("enabled-languages-count")).toHaveTextContent(
      `2 of ${languages.length} enabled`
    );
  });

  test("opens dropdown on focus, filters by native script or ISO code, and highlights matches", () => {
    render(<StatefulCombobox />);

    const input = screen.getByRole("textbox", { name: "Enabled languages" });
    userEvent.click(input);
    userEvent.type(input, "espanol");

    const spanishOption = screen.getByTestId("language-option-es");
    expect(spanishOption).toBeInTheDocument();
    expect(spanishOption.querySelector("mark")).toHaveTextContent("Español");
  });

  test("adds multiple languages consecutively via Enter and keeps the menu open with first item highlighted", () => {
    const onAddSpy = jest.fn();
    render(<StatefulCombobox onAddSpy={onAddSpy} />);

    const input = screen.getByRole("textbox", { name: "Enabled languages" });
    userEvent.click(input);
    userEvent.type(input, "es{enter}");

    expect(onAddSpy).toHaveBeenCalledWith("es");
    expect(screen.getByTestId("language-chip-es")).toBeInTheDocument();
    expect(input).toHaveValue("");

    // Menu stays open for rapid consecutive additions
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    userEvent.type(input, "fr{enter}");
    expect(onAddSpy).toHaveBeenCalledWith("fr");
    expect(screen.getByTestId("language-chip-fr")).toBeInTheDocument();
  });

  test("removes chips via chip close button and Backspace in empty input, never removing English", () => {
    const onRemoveSpy = jest.fn();
    render(
      <StatefulCombobox initialEnabled={["sm", "fr"]} onRemoveSpy={onRemoveSpy} />
    );

    const input = screen.getByRole("textbox", { name: "Enabled languages" });
    userEvent.click(input);
    userEvent.type(input, "{backspace}");

    expect(onRemoveSpy).toHaveBeenCalledWith("fr");
    expect(screen.queryByTestId("language-chip-fr")).not.toBeInTheDocument();

    const removeSamoan = screen.getByRole("button", { name: "Remove Samoan" });
    userEvent.click(removeSamoan);
    expect(onRemoveSpy).toHaveBeenCalledWith("sm");
    expect(screen.queryByTestId("language-chip-sm")).not.toBeInTheDocument();

    // Backspace with only English left does not remove English
    userEvent.type(input, "{backspace}");
    expect(onRemoveSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("language-chip-EN")).toBeInTheDocument();
  });

  test("shows Already enabled section with inline Remove for non-English and Default for English", () => {
    const onRemoveSpy = jest.fn();
    render(
      <StatefulCombobox initialEnabled={["sm"]} onRemoveSpy={onRemoveSpy} />
    );

    const input = screen.getByRole("textbox", { name: "Enabled languages" });
    userEvent.click(input);
    userEvent.type(input, "samoan");

    const alreadyEnabledSamoan = screen.getByTestId(
      "language-already-enabled-sm"
    );
    expect(alreadyEnabledSamoan).toHaveTextContent("Samoan");
    const removeBtn = within(alreadyEnabledSamoan).getByRole("button", {
      name: "Remove",
    });
    userEvent.click(removeBtn);

    expect(onRemoveSpy).toHaveBeenCalledWith("sm");
    expect(screen.queryByTestId("language-chip-sm")).not.toBeInTheDocument();

    // Searching English shows Default lock indicator and no Remove button
    userEvent.type(input, "english");
    const alreadyEnabledEnglish = screen.getByTestId(
      "language-already-enabled-EN"
    );
    expect(alreadyEnabledEnglish).toHaveTextContent("Default");
    expect(
      within(alreadyEnabledEnglish).queryByRole("button", { name: "Remove" })
    ).toBeNull();
  });

  test("shows friendly empty state with Clear search button for unmatched queries", () => {
    render(<StatefulCombobox />);

    const input = screen.getByRole("textbox", { name: "Enabled languages" });
    userEvent.click(input);
    userEvent.type(input, "klingon");

    expect(
      screen.getByText('No languages match "klingon"')
    ).toBeInTheDocument();

    const clearBtn = within(screen.getByRole("listbox")).getByRole("button", {
      name: "Clear search",
    });
    userEvent.click(clearBtn);
    expect(input).toHaveValue("");
    expect(screen.getByTestId("language-option-es")).toBeInTheDocument();
  });

  test("shows RTL badge on RTL chips and dropdown options", () => {
    render(<StatefulCombobox initialEnabled={["ar"]} />);

    const arabicChip = screen.getByTestId("language-chip-ar");
    expect(arabicChip).toHaveTextContent("RTL");

    const input = screen.getByRole("textbox", { name: "Enabled languages" });
    userEvent.click(input);
    userEvent.type(input, "dhivehi");

    const dhivehiOption = screen.getByTestId("language-option-dv");
    expect(dhivehiOption).toHaveTextContent("RTL");
    expect(dhivehiOption).toHaveTextContent("ދިވެހި");
    expect(dhivehiOption).not.toHaveTextContent("ދިވެހި,");
  });

  test("clears keyboard chip highlight when focusing back into the input", () => {
    render(<StatefulCombobox initialEnabled={["sm", "dv"]} />);

    const input = screen.getByRole("textbox", { name: "Enabled languages" });
    userEvent.click(input);
    fireEvent.keyDown(input, { key: "ArrowLeft" });

    const dhivehiChip = screen.getByTestId("language-chip-dv");
    expect(dhivehiChip.className).toContain("ring-2");

    fireEvent.focus(input);
    expect(dhivehiChip.className).not.toContain("ring-2");
  });

  test("displays error banner when error prop is passed", () => {
    render(
      <SupportedLanguagesCombobox
        languages={languages}
        enabledCodes={[]}
        onAdd={jest.fn()}
        onRemove={jest.fn()}
        error="Failed to save language preference"
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Failed to save language preference"
    );
  });
});
