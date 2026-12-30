/* eslint-disable i18next/no-literal-string */
import "./index";
import { FieldRuleOperator, FormLogicOperator } from "../generated/graphql";
import { getDataForExport } from "./ExportUtils";

const elements = [
  {
    id: 1,
    typeId: "WelcomeMessage",
    isInput: false,
    exportId: "welcome",
    position: 0,
  },
  {
    id: 2,
    typeId: "YesNo",
    isInput: true,
    exportId: "keep_going",
    position: 1,
  },
  {
    id: 3,
    typeId: "ShortText",
    isInput: true,
    exportId: "archived_question",
    position: 2,
  },
  {
    id: 4,
    typeId: "ShortText",
    isInput: true,
    exportId: "follow_up",
    position: 3,
  },
  {
    id: 5,
    typeId: "SaveScreen",
    isInput: false,
    exportId: "save",
    position: 4,
  },
  {
    id: 6,
    typeId: "ThankYou",
    isInput: false,
    exportId: "thanks",
    position: 5,
  },
].map((el) => ({
  ...el,
  jumpToId: null as number | null,
  componentSettings: {},
  subordinateTo: null as number | null,
}));

const response = {
  id: 10,
  surveyId: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: null,
  isPractice: false,
  isDuplicateIp: false,
  userId: null,
  accountEmail: null,
  archived: false,
  data: {
    2: true,
    3: "preserved answer",
    4: "visible answer",
  },
};

test("always-skipped element answers are included in the export", () => {
  const alwaysSkipElements = elements.map((el) =>
    el.id === 2 ? { ...el, jumpToId: 4 } : el
  );
  const { rows, columns } = getDataForExport(
    [response],
    alwaysSkipElements,
    []
  );
  expect(columns).toContain("archived_question");
  expect(rows[0].archived_question).toBe("preserved answer");
  expect(rows[0].follow_up).toBe("visible answer");
});

test("a chain of always-skipped questions still exports stored answers", () => {
  const chainedSkipElements = elements.map((el) =>
    el.id === 2 ? { ...el, jumpToId: 5 } : el
  );
  const { rows } = getDataForExport([response], chainedSkipElements, []);
  expect(rows[0].archived_question).toBe("preserved answer");
  expect(rows[0].follow_up).toBe("visible answer");
});

test("conditionally skipped leftover answers stay out of the export", () => {
  const rules = [
    {
      formElementId: 2,
      jumpToId: 4,
      position: 1,
      booleanOperator: FormLogicOperator.Or,
      conditions: [
        {
          subjectId: 2,
          operator: FieldRuleOperator.Equal,
          value: true,
        },
      ],
    },
  ];
  const { rows } = getDataForExport([response], elements, rules as any);
  expect(rows[0].archived_question).toBeUndefined();
  expect(rows[0].follow_up).toBe("visible answer");
});
