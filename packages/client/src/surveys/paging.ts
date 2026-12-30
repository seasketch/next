import { componentExportHelpers } from "../formElements";
import {
  FieldRuleOperator,
  FormLogicOperator,
  SurveyAppFormElementFragment,
  SurveyAppRuleFragment,
} from "../generated/graphql";

export interface SurveyPagingState<T> {
  /** If true, previous FormElement is WelcomeMessage */
  isFirstQuestion: boolean;
  /** If true, next FormElement is ThankYou */
  isLastQuestion: boolean;
  /** Next FormElement that should be displayed */
  nextFormElement: T | null;
  previousFormElement: T | null;
  sortedFormElements: T[];
}
/**
 * Takes the current state of a survey and determines the next page that should
 * be displayed based on question order, rule conditions, and answers
 *
 * @param currentIndex index of current FormElement/page displayed
 * @param sortedFormElements form elements sorted by position, with
 * WelcomeMessage and ThankYou at the ends
 * @param rules FormLogicRules that determine advancement based on answers
 * @param answers All answers to questions, keyed by FormElement.id
 * @returns
 */
export function getSurveyPagingState<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings"
  >
>(
  currentIndex: number,
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[],
  answers: { [formElementId: number]: any }
): SurveyPagingState<T> {
  const current = sortedFormElements[currentIndex];
  if (!current) {
    throw new Error(`No FormElement at index ${currentIndex}`);
  }
  // Full path up to this point must be calculated so that previousFormElement
  // can be determined.
  const path = calculatePathToElement(
    current.id,
    sortedFormElements,
    rules,
    answers
  );

  const next = getNextFormElement(current, sortedFormElements, rules, answers);
  return {
    isLastQuestion: next?.typeId === "SaveScreen",
    isFirstQuestion: currentIndex === 1,
    previousFormElement: path[path.length - 2],
    nextFormElement: next,
    sortedFormElements,
  };
}

export function getUnskippedInputElementsForCompletedResponse<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "isInput"
  >
>(
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[],
  answers: { [formElementId: number]: any }
) {
  const ThankYou = sortedFormElements.find((el) => el.typeId === "ThankYou");
  if (!ThankYou) {
    throw new Error(`Could not find ThankYou element`);
  }
  const path = calculatePathToElement(
    ThankYou.id,
    sortedFormElements,
    rules,
    answers
  );
  return path.filter((el) => el.isInput);
}

/**
 * Input elements that skip logic never shows, regardless of answers.
 * Used so preserved answers on always-skipped questions can still be exported.
 */
export function getAlwaysSkippedInputElements<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "isInput" | "subordinateTo"
  >
>(
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[]
) {
  const reachableIds = getReachableFormElementIds(sortedFormElements, rules);
  return sortedFormElements.filter(
    (el) => el.isInput && !reachableIds.has(el.id)
  );
}

function getReachableFormElementIds<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "subordinateTo"
  >
>(
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[]
) {
  const reachableIds = new Set<number>();
  if (sortedFormElements.length === 0) {
    return reachableIds;
  }
  const queue: T[] = [sortedFormElements[0]];
  reachableIds.add(sortedFormElements[0].id);
  while (queue.length) {
    const current = queue.shift()!;
    for (const next of getPossibleNextFormElements(
      current,
      sortedFormElements,
      rules
    )) {
      if (!reachableIds.has(next.id)) {
        reachableIds.add(next.id);
        queue.push(next);
      }
    }
  }
  return reachableIds;
}

function getPossibleNextFormElements<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "subordinateTo"
  >
>(
  current: T,
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[]
): T[] {
  const subordinateElements = sortedFormElements.filter(
    (el) => !!el.subordinateTo
  );
  const topLevelElements = sortedFormElements.filter((el) => !el.subordinateTo);
  const next: T[] = [];

  const subordinatesOfCurrent = subordinateElements.filter(
    (el) => el.subordinateTo === current.id
  );
  if (subordinatesOfCurrent.length) {
    next.push(...subordinatesOfCurrent);
    next.push(
      ...getPossibleNextTopLevelElements(current, topLevelElements, rules)
    );
    return uniqueFormElements(next);
  }

  if (current.subordinateTo) {
    const siblings = subordinateElements.filter(
      (el) => el.subordinateTo === current.subordinateTo
    );
    const idx = siblings.findIndex((el) => el.id === current.id);
    if (idx !== -1) {
      next.push(...siblings.slice(idx + 1));
    }
    const parent = topLevelElements.find(
      (el) => el.id === current.subordinateTo
    );
    if (parent) {
      next.push(
        ...getPossibleNextTopLevelElements(parent, topLevelElements, rules)
      );
    }
    return uniqueFormElements(next);
  }

  return getPossibleNextTopLevelElements(current, topLevelElements, rules);
}

function getPossibleNextTopLevelElements<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "subordinateTo"
  >
>(
  current: T,
  topLevelElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[]
): T[] {
  const currentIndex = topLevelElements.indexOf(current);
  if (currentIndex === -1) {
    return [];
  }
  const nextByPosition = topLevelElements[currentIndex + 1];
  let nextByJumpToId = current.jumpToId
    ? topLevelElements.find((el) => el.id === current.jumpToId)
    : undefined;
  if (
    nextByJumpToId &&
    topLevelElements.indexOf(nextByJumpToId) < currentIndex
  ) {
    nextByJumpToId = undefined;
  }

  if (currentIndex === 0) {
    return nextByPosition ? [nextByPosition] : [];
  } else if (currentIndex === topLevelElements.length - 1) {
    return [];
  } else if (
    currentIndex === topLevelElements.length - 3 ||
    currentIndex === topLevelElements.length - 2
  ) {
    return nextByPosition ? [nextByPosition] : [];
  }

  const next: T[] = [];
  const defaultNext = nextByJumpToId || nextByPosition;
  if (defaultNext) {
    next.push(defaultNext);
  }
  const currentRules = rules.filter((rule) => rule.formElementId === current.id);
  for (const rule of currentRules) {
    const jumpTarget = topLevelElements.find((el) => el.id === rule.jumpToId!);
    if (jumpTarget && topLevelElements.indexOf(jumpTarget) >= currentIndex) {
      next.push(jumpTarget);
    }
  }
  return uniqueFormElements(next);
}

function uniqueFormElements<T extends { id: number }>(elements: T[]) {
  const seen = new Set<number>();
  return elements.filter((el) => {
    if (seen.has(el.id)) {
      return false;
    }
    seen.add(el.id);
    return true;
  });
}

function calculatePathToElement<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "subordinateTo"
  >
>(
  currentId: number,
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[],
  answers: { [formElementId: number]: any }
): T[] {
  const currentIndex = sortedFormElements.findIndex(
    (el) => el.id === currentId
  );
  if (currentIndex === 0) {
    return [sortedFormElements[0]];
  }
  const path: T[] = [];
  let recursionLimit = 20_000;
  let step: T | null = sortedFormElements[0];
  path.push(sortedFormElements[0]);
  while (step !== null && recursionLimit--) {
    step = getNextFormElement(step, sortedFormElements, rules, answers);
    if (step) {
      path.push(step);
      if (step.id === currentId) {
        return path;
      }
      if (
        sortedFormElements.indexOf(step) > currentIndex &&
        !step.subordinateTo
      ) {
        throw new Error(
          `Stepped past current formElement! ${path
            .map((p) => p.typeId + ":" + p.id)
            .join(" => ")}. step = ${
            step.typeId + ":" + step.id
          }. index = ${sortedFormElements.indexOf(
            step
          )}. currentIndex = ${currentIndex}. recursion limit: ${recursionLimit}`
        );
      }
    }
  }
  if (recursionLimit < 1) {
    throw new Error(`Reached recursion limit while calculating survey path`);
  } else {
    throw new Error(`Never reached currentIndex while calculating survey path`);
  }
}

function getNextFormElement<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "subordinateTo"
  >
>(
  current: T,
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[],
  answers: { [formElementId: number]: any }
): T | null {
  const subordinateElements = sortedFormElements.filter(
    (el) => !!el.subordinateTo
  );
  sortedFormElements = sortedFormElements.filter((el) => !el.subordinateTo);
  const originalAnswers = answers;
  answers = { ...answers };
  for (const el of sortedFormElements) {
    if (answers[el.id] !== undefined) {
      const C = componentExportHelpers[el.typeId];
      if (!C) {
        throw new Error(`Could not find component ${el.typeId}`);
      }
      answers[el.id] = C.getValueForRuleEvaluation(
        answers[el.id],
        el.componentSettings
      );
    }
  }

  const matchingSubordinateElements = subordinateElements
    .filter((el) => el.subordinateTo === current.id)
    .filter((el) =>
      componentExportHelpers[current.typeId].shouldDisplaySubordinateElement!(
        el.id,
        current.componentSettings,
        originalAnswers[current.id]
      )
    );
  // Subordinate Elements and their parents don't support rules (yet?) so we'll
  // ignore them
  if (matchingSubordinateElements.length) {
    // We are currently on a question that has subordinate elements next
    // Get the first in the list
    return matchingSubordinateElements[0];
  } else if (current.subordinateTo) {
    const parent = sortedFormElements.find(
      (el) => el.id === current.subordinateTo
    );
    if (!parent) {
      throw new Error("Parent of subordinate not found");
    }

    // We are already on a subordinate element
    // Get the subordinate's siblings
    const siblings = subordinateElements
      .filter((el) => el.subordinateTo === current.subordinateTo)
      .filter((el) =>
        componentExportHelpers[parent.typeId].shouldDisplaySubordinateElement!(
          el.id,
          parent.componentSettings,
          originalAnswers[parent.id]
        )
      );
    const idx = siblings.indexOf(current);
    if (idx === siblings.length - 1) {
      // on the last subordinate, so go to the next question after the parent
      const currentIndex = sortedFormElements.indexOf(parent);
      return sortedFormElements[currentIndex + 1];
    } else {
      return siblings[idx + 1];
    }
  }

  // If we get to here, not on a subordinate element or it's parent

  const currentIndex = sortedFormElements.indexOf(current);
  let nextByPosition = sortedFormElements[currentIndex + 1];
  let nextByJumpToId = current.jumpToId
    ? sortedFormElements.find((el) => el.id === current.jumpToId)
    : undefined;
  if (
    nextByJumpToId &&
    sortedFormElements.indexOf(nextByJumpToId) < currentIndex
  ) {
    console.warn(
      `Ignoring invalid skip logic rule that would jump backward in survey`
    );
    nextByJumpToId = undefined;
  }
  if (currentIndex === 0) {
    // On WelcomeMessage page, no answers to evaluate
    return nextByPosition;
  } else if (currentIndex === sortedFormElements.length - 1) {
    // On ThankYou page, survey is complete
    return null;
  } else if (currentIndex === sortedFormElements.length - 3) {
    // On the last question before SaveScreen page. Cannot jump since that would
    // require going backwards
    return nextByPosition;
  } else if (currentIndex === sortedFormElements.length - 2) {
    // On the last question before ThankYou page. Cannot jump since that would
    // require going backwards
    return nextByPosition;
  } else {
    // Could be anywhere from the first question to the 2nd to last question

    // See what rules apply to the current formElement and sort them into
    // evaluation order
    const currentRules = rules
      .filter((rule) => rule.formElementId === current.id)
      .sort((a, b) => a.position - b.position);

    // Evaluate current rules to see if any pass and redirect the flow
    for (const rule of currentRules) {
      if (evaluateRule(rule, answers, sortedFormElements)) {
        // If passes, find the form element specified that should be skipped to
        const next = sortedFormElements.find((el) => el.id === rule.jumpToId!);
        if (!next) {
          console.warn(
            `Could not find FormElement refered to by jumpToId=${rule.jumpToId}`
          );
        } else if (
          // make sure it would not require skipping backwards
          sortedFormElements.indexOf(next) < currentIndex
        ) {
          console.warn(`Skipping logic rule that would mean jumping backwards`);
        } else {
          // If everything looks good, follow the skip
          return next;
        }
      }
    }
    // If no rules evaluate to true, go to the next element, whether that is
    // specified by current FormElement.jumpToId or just the next in the list
    return nextByJumpToId || nextByPosition;
  }
}

function evaluateRule(
  rule: Pick<SurveyAppRuleFragment, "conditions" | "booleanOperator">,
  answers: { [formElementId: number]: any },
  formElements: Pick<SurveyAppFormElementFragment, "id" | "typeId">[]
): boolean {
  for (const condition of rule.conditions || []) {
    const answer = answers[condition.subjectId];
    if (
      isYesNoEqualsNo(condition, formElements)
        ? answer !== true
        : evaluateCondition(condition.operator, condition.value, answer)
    ) {
      // if OR, early return true if passing.
      if (rule.booleanOperator === FormLogicOperator.Or) {
        return true;
      }
    } else {
      // if AND, early return false if not passing
      if (rule.booleanOperator === FormLogicOperator.And) {
        return false;
      }
    }
  }
  // If AND, all have passed by here
  // If Or, all have failed
  return rule.booleanOperator === FormLogicOperator.And;
}

/**
 * A yes/no "= No" condition matches every answer other than Yes, including an
 * unanswered question. The logic editor only offers Yes and No, and displays a
 * condition with no stored value as No, so null and false both mean No.
 * Published surveys rely on null conditions matching unanswered questions.
 */
function isYesNoEqualsNo(
  condition: { subjectId: number; operator: FieldRuleOperator; value?: any },
  formElements: Pick<SurveyAppFormElementFragment, "id" | "typeId">[]
) {
  return (
    condition.operator === FieldRuleOperator.Equal &&
    condition.value !== true &&
    formElements.find((el) => el.id === condition.subjectId)?.typeId ===
      "YesNo"
  );
}

function evaluateCondition(
  operator: FieldRuleOperator,
  value: any,
  answer: any
) {
  switch (operator) {
    case FieldRuleOperator.Contains:
      if (Array.isArray(answer)) {
        return answer.indexOf(value) !== -1;
      } else {
        // eslint-disable-next-line eqeqeq
        return answer == value;
      }
    case FieldRuleOperator.Equal:
      if (Array.isArray(answer)) {
        return answer.indexOf(value) !== -1;
      } else {
        // eslint-disable-next-line eqeqeq
        return answer == value;
      }
    case FieldRuleOperator.GreaterThan:
      return answer > value;
    case FieldRuleOperator.IsBlank:
      return (
        // eslint-disable-next-line eqeqeq
        answer == null || answer == undefined || answer == "" || answer == " "
      );
    case FieldRuleOperator.LessThan:
      return answer < value;
    case FieldRuleOperator.NotEqual:
      if (Array.isArray(answer)) {
        return answer.indexOf(value) === -1;
      } else {
        // eslint-disable-next-line eqeqeq
        return answer != value;
      }
    default:
      throw new Error(`Unsupported operator ${operator}`);
  }
}
