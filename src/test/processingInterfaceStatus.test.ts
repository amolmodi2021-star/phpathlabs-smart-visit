// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  processingStatusLabel,
  resolveProcessingInterfaceStatus,
} from "@/lib/processingInterfaceStatus";
import { DEFAULT_PROCESSING_MACHINE_HIERARCHY } from "@/lib/processingHierarchy";

const hier = DEFAULT_PROCESSING_MACHINE_HIERARCHY;

describe("resolveProcessingInterfaceStatus", () => {
  const base = {
    sampleId: "2612050001A",
    currentMachine: "Sysmex XP-300",
    hierarchy: hier,
    registrationId: "reg-1",
    pendingTestIds: ["t-cbc"],
    testParamsMap: {
      "t-cbc": [
        {
          is_subheader: false,
          report_test_parameters: {
            id: "p-wbc",
            is_calculated: false,
          },
        },
      ],
    },
    patientResults: [] as any[],
  };

  it("is waiting with no orders or logs", () => {
    expect(resolveProcessingInterfaceStatus(base)).toBe("waiting");
  });

  it("is processing after query_tests for matching machine", () => {
    expect(
      resolveProcessingInterfaceStatus({
        ...base,
        interfaceLogs: [
          {
            sample_id: "2612050001A",
            machine_id: "XP-300",
            event_type: "query_tests",
            direction: "outgoing",
          },
        ],
      }),
    ).toBe("processing");
  });

  it("is results_arrived when interface value is pending", () => {
    expect(
      resolveProcessingInterfaceStatus({
        ...base,
        patientResults: [
          {
            registration_id: "reg-1",
            test_id: "t-cbc",
            parameter_id: "p-wbc",
            status: "pending",
            result_value: "7.2",
            is_from_interface: true,
            entered_by: "INTERFACE",
          },
        ],
      }),
    ).toBe("results_arrived");
  });

  it("prefers results_arrived over processing", () => {
    expect(
      resolveProcessingInterfaceStatus({
        ...base,
        orders: [
          {
            sample_id: "2612050001A",
            status: "in_progress",
            tests: [{ code: "WBC", machine_id: "Sysmex", status: "in_progress" }],
          },
        ],
        patientResults: [
          {
            registration_id: "reg-1",
            test_id: "t-cbc",
            parameter_id: "p-wbc",
            status: "pending",
            result_value: "7.2",
            is_from_interface: true,
          },
        ],
      }),
    ).toBe("results_arrived");
  });
});

describe("processingStatusLabel", () => {
  it("formats processing with machine name", () => {
    expect(processingStatusLabel("processing", "Sysmex XP-300")).toBe(
      "Processing in Sysmex XP-300",
    );
  });
});
