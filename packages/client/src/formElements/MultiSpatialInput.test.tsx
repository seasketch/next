/* eslint-disable i18next/no-literal-string */
import React, { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SketchGeometryType } from "../generated/graphql";
import { FormElementLayoutContext } from "../surveys/SurveyAppLayout";
import { defaultStyle } from "../surveys/appearance";
import { questionBodyFromMarkdown } from "./fromMarkdown";
import MultiSpatialInput, {
  MultiSpatialInputValueType,
  STAGES,
} from "./MultiSpatialInput";

const mockCreate = jest.fn();
const mockSetCollection = jest.fn();
const mockFinishEditing = jest.fn();
const mockClearSelection = jest.fn();
const mockSelectFeature = jest.fn();
const mockConfirm = jest.fn();
const mockAlert = jest.fn();

let latestDrawOnChange:
  | ((feature: any, hasKinks: boolean) => Promise<void> | void)
  | null = null;
let latestDrawOnCancel: (() => void) | null = null;
let mockSelection: any = null;

jest.mock("framer-motion", () => {
  const React = require("react");
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => (
      <>{children}</>
    ),
    motion: {
      div: ({
        children,
        className,
      }: {
        children: React.ReactNode;
        className?: string;
      }) => <div className={className}>{children}</div>,
    },
  };
});

jest.mock("../admin/surveys/BasemapMultiSelectInput", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("../admin/surveys/BoundsInput", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("../draw/MapSettingsPopup", () => ({
  __esModule: true,
  Measure: () => null,
  ResetView: () => null,
  ShowCoordinates: () => null,
  ShowScaleBar: () => null,
  ZoomToFeature: () => null,
}));

jest.mock("../admin/surveys/useMapEssentials", () => ({
  __esModule: true,
  default: () => ({ basemaps: [], bounds: [-10, -10, 10, 10] }),
  defaultStartingBounds: [-10, -10, 10, 10],
}));

jest.mock("../dataLayers/BasemapContext", () => {
  const React = require("react");
  const BasemapContext = React.createContext({ basemaps: [] });
  return {
    __esModule: true,
    BasemapContext,
    default: ({ children }: { children: React.ReactNode }) => (
      <BasemapContext.Provider value={{ basemaps: [] }}>
        {children}
      </BasemapContext.Provider>
    ),
  };
});

jest.mock("../dataLayers/MapManagerContextProvider", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("../dataLayers/MapUIContext", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("../components/MapboxMap", () => ({
  __esModule: true,
  default: () => <div data-testid="mock-mapbox-map" />,
}));

jest.mock("../components/MapPicker", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

jest.mock("./DigitizingMiniMap", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("./usePolygonTooLargePaint", () => ({
  usePolygonTooLargePaint: () => {},
}));

const mockDialog = {
  confirm: mockConfirm,
  alert: mockAlert,
};

jest.mock("../components/useDialog", () => ({
  __esModule: true,
  default: () => mockDialog,
}));

jest.mock("../projects/Sketches/SketchForm", () => ({
  __esModule: true,
  default: () => <div data-testid="mock-sketch-form" />,
}));

jest.mock("../draw/useMapboxGLDraw", () => {
  const EMPTY_FEATURE_COLLECTION = {
    type: "FeatureCollection",
    features: [],
  };
  const DigitizingState = {
    CREATE: 0,
    STARTED: 1,
    CAN_COMPLETE: 2,
    EDITING: 3,
    NO_SELECTION: 4,
    DISABLED: 5,
    UNFINISHED: 6,
    PREPROCESSING: 7,
    PREPROCESSING_ERROR: 8,
    PAUSED_FOR_MEASUREMENT: 9,
  };
  return {
    __esModule: true,
    EMPTY_FEATURE_COLLECTION,
    DigitizingState,
    default: (
      _ctx: any,
      _geomType: any,
      _initialValue: any,
      onChange: (feature: any, hasKinks: boolean) => void,
      onCancel?: () => void
    ) => {
      latestDrawOnChange = onChange;
      latestDrawOnCancel = onCancel || null;
      return {
        digitizingState: DigitizingState.CREATE,
        disable: jest.fn(),
        enable: jest.fn(),
        create: mockCreate,
        actions: {
          edit: jest.fn(),
          finishEditing: mockFinishEditing,
          clearSelection: mockClearSelection,
          selectFeature: mockSelectFeature,
          setUnfinished: jest.fn(),
          setPolygonTooLarge: jest.fn(),
          readSelectedFeature: () => null,
        },
        selfIntersects: false,
        selection: mockSelection,
        setCollection: mockSetCollection,
        resetFeature: jest.fn(),
        dragTarget: null,
      };
    },
  };
});

const drawnPoint = {
  type: "Feature" as const,
  id: "point-1",
  properties: {},
  geometry: {
    type: "Point" as const,
    coordinates: [168.3, -17.7],
  },
};

const savedPoint = {
  type: "Feature" as const,
  id: "saved-1",
  properties: {},
  geometry: {
    type: "Point" as const,
    coordinates: [168.4, -17.8],
  },
};

function Harness({
  isRequired,
  initialStage = STAGES.DRAWING_INTRO,
  initialValue,
  onRequestNext = jest.fn(),
  onChangeSpy = jest.fn(),
  onStageSpy = jest.fn(),
}: {
  isRequired: boolean;
  initialStage?: STAGES;
  initialValue?: MultiSpatialInputValueType;
  onRequestNext?: jest.Mock;
  onChangeSpy?: jest.Mock;
  onStageSpy?: jest.Mock;
}) {
  const [stage, setStage] = useState<number>(initialStage);
  const [value, setValue] = useState<MultiSpatialInputValueType | undefined>(
    initialValue
  );

  return (
    <FormElementLayoutContext.Provider
      value={{
        mapPortal: null,
        style: { ...defaultStyle, isDark: false, isSmall: false },
      }}
    >
      <MultiSpatialInput
        id={42}
        body={questionBodyFromMarkdown("# Where do you live?")}
        isRequired={isRequired}
        componentSettings={{}}
        alternateLanguageSettings={{}}
        value={value}
        editable={false}
        onChange={(v, errors) => {
          setValue(v);
          onChangeSpy(v, errors);
        }}
        onSubmit={jest.fn()}
        isSpatial={true}
        sketchClass={
          {
            id: 1,
            geometryType: SketchGeometryType.Point,
            form: { formElements: [], logicRules: [] },
          } as any
        }
        featureNumber={1}
        stage={stage}
        onRequestStageChange={(nextStage) => {
          onStageSpy(nextStage);
          setStage(nextStage);
        }}
        onRequestNext={onRequestNext}
        onRequestPrevious={jest.fn()}
      />
    </FormElementLayoutContext.Provider>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  latestDrawOnChange = null;
  latestDrawOnCancel = null;
  mockSelection = null;
  mockConfirm.mockResolvedValue(true);
});

test("canceling the first drawn shape returns to DRAWING_INTRO instead of LIST_SHAPES and keeps validation error", async () => {
  const onChangeSpy = jest.fn();
  const onStageSpy = jest.fn();
  const onRequestNext = jest.fn();

  render(
    <Harness
      isRequired={true}
      onChangeSpy={onChangeSpy}
      onStageSpy={onStageSpy}
      onRequestNext={onRequestNext}
    />
  );

  await waitFor(() => {
    expect(onChangeSpy).toHaveBeenCalledWith(
      { collection: { type: "FeatureCollection", features: [] } },
      true
    );
  });

  await act(async () => {
    await latestDrawOnChange?.(drawnPoint, false);
  });

  await waitFor(() => {
    expect(screen.getByTestId("mock-sketch-form")).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  await waitFor(() => {
    expect(mockConfirm).toHaveBeenCalled();
    expect(onStageSpy).toHaveBeenLastCalledWith(STAGES.DRAWING_INTRO);
  });

  expect(screen.queryByRole("button", { name: "Next Question" })).toBeNull();
  expect(onChangeSpy).toHaveBeenLastCalledWith(
    { collection: { type: "FeatureCollection", features: [] } },
    true
  );
  expect(onRequestNext).not.toHaveBeenCalled();
});

test("saving a drawn shape enters LIST_SHAPES with no error and enables Next Question", async () => {
  const onChangeSpy = jest.fn();
  const onStageSpy = jest.fn();
  const onRequestNext = jest.fn();

  render(
    <Harness
      isRequired={true}
      onChangeSpy={onChangeSpy}
      onStageSpy={onStageSpy}
      onRequestNext={onRequestNext}
    />
  );

  await act(async () => {
    await latestDrawOnChange?.(drawnPoint, false);
  });

  await waitFor(() => {
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(onStageSpy).toHaveBeenLastCalledWith(STAGES.LIST_SHAPES);
    expect(
      screen.getByRole("button", { name: "Next Question" })
    ).toBeInTheDocument();
  });

  expect(onChangeSpy).toHaveBeenLastCalledWith(
    expect.objectContaining({
      collection: expect.objectContaining({
        features: [expect.objectContaining({ id: "point-1" })],
      }),
    }),
    false
  );

  fireEvent.click(screen.getByRole("button", { name: "Next Question" }));
  expect(onRequestNext).toHaveBeenCalledTimes(1);
});

test("canceling a second new shape returns to LIST_SHAPES when a saved shape still exists", async () => {
  const onStageSpy = jest.fn();

  render(
    <Harness
      isRequired={true}
      initialStage={STAGES.LIST_SHAPES}
      initialValue={{
        collection: {
          type: "FeatureCollection",
          features: [savedPoint as any],
        },
      }}
      onStageSpy={onStageSpy}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "New Shape" }));

  await act(async () => {
    await latestDrawOnChange?.(drawnPoint, false);
  });

  await waitFor(() => {
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  await waitFor(() => {
    expect(onStageSpy).toHaveBeenLastCalledWith(STAGES.LIST_SHAPES);
  });
  expect(
    screen.getByRole("button", { name: "Next Question" })
  ).toBeInTheDocument();
});

test("LIST_SHAPES hides Next Question when required and empty, but allows it when optional", () => {
  const onRequestNext = jest.fn();

  const { unmount } = render(
    <Harness
      isRequired={true}
      initialStage={STAGES.LIST_SHAPES}
      initialValue={{
        collection: { type: "FeatureCollection", features: [] },
      }}
      onRequestNext={onRequestNext}
    />
  );

  expect(screen.queryByRole("button", { name: "Next Question" })).toBeNull();
  unmount();

  render(
    <Harness
      isRequired={false}
      initialStage={STAGES.LIST_SHAPES}
      initialValue={{
        collection: { type: "FeatureCollection", features: [] },
      }}
      onRequestNext={onRequestNext}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "Next Question" }));
  expect(onRequestNext).toHaveBeenCalledTimes(1);
});

test("canceling an unsaved shape via map draw cancel returns to DRAWING_INTRO when empty", async () => {
  const onStageSpy = jest.fn();
  mockSelection = drawnPoint;

  render(
    <Harness
      isRequired={true}
      initialStage={STAGES.SHAPE_EDITOR}
      initialValue={{
        collection: { type: "FeatureCollection", features: [] },
      }}
      onStageSpy={onStageSpy}
    />
  );

  await act(async () => {
    latestDrawOnCancel?.();
  });

  await waitFor(() => {
    expect(onStageSpy).toHaveBeenLastCalledWith(STAGES.DRAWING_INTRO);
  });
  expect(mockSetCollection).toHaveBeenCalledWith({
    type: "FeatureCollection",
    features: [],
  });
});

test("placing a new point after deleting the previous point opens Save and saves on the first attempt even if selection was stale", async () => {
  const onChangeSpy = jest.fn();
  const onStageSpy = jest.fn();
  mockSelection = savedPoint;

  render(
    <Harness
      isRequired={true}
      initialStage={STAGES.DRAWING_INTRO}
      initialValue={{
        collection: { type: "FeatureCollection", features: [] },
      }}
      onChangeSpy={onChangeSpy}
      onStageSpy={onStageSpy}
    />
  );

  await act(async () => {
    await latestDrawOnChange?.(drawnPoint, false);
  });

  await waitFor(() => {
    expect(onStageSpy).toHaveBeenLastCalledWith(STAGES.SHAPE_EDITOR);
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(onStageSpy).toHaveBeenLastCalledWith(STAGES.LIST_SHAPES);
  });

  expect(onChangeSpy).toHaveBeenLastCalledWith(
    expect.objectContaining({
      collection: expect.objectContaining({
        features: [expect.objectContaining({ id: "point-1" })],
      }),
    }),
    false
  );
});
