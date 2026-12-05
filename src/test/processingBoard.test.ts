// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  buildProcessingBoard,
  testHasPendingResults,
} from "@/lib/processingBoard";
import {
  DEFAULT_PROCESSING_MACHINE_HIERARCHY,
  resolveHierarchyMachine,
  hierarchyIndex,
  parseProcessingHierarchy,
  mergeDiscoveredMachines,
  OTHERS_MACHINE_LABEL,
} from "@/lib/processingHierarchy";

describe("resolveHierarchyMachine", () => {
  const hier = DEFAULT_PROCESSING_MACHINE_HIERARCHY;

  it("maps Sysmex / XP-300 aliases to Sysmex XP-300", () => {
    expect(resolveHierarchyMachine("Sysmex", hier)).toBe("Sysmex XP-300");
    expect(resolveHierarchyMachine("XP-300", hier)).toBe("Sysmex XP-300");
    expect(resolveHierarchyMachine("Sysmex XP-300", hier)).toBe("Sysmex XP-300");
  });

  it("maps Maglumi / Snibe aliases", () => {
    expect(resolveHierarchyMachine("Maglumi", hier)).toBe("Snibe Maglumi");
    expect(resolveHierarchyMachine("Snibe", hier)).toBe("Snibe Maglumi");
  });

  it("maps BioRad D-10 and Thermo aliases", () => {
    expect(resolveHierarchyMachine("BioRad", hier)).toBe("BioRad D-10");
    expect(resolveHierarchyMachine("D-10", hier)).toBe("BioRad D-10");
    expect(resolveHierarchyMachine("Thermo", hier)).toBe("Thermo Scientific");
    expect(resolveHierarchyMachine("Indiko", hier)).toBe("Thermo Scientific");
  });

  it("sends unknown instruments to Others", () => {
    expect(resolveHierarchyMachine("Mystery Box", hier)).toBe(OTHERS_MACHINE_LABEL);
    expect(resolveHierarchyMachine("", hier)).toBe(OTHERS_MACHINE_LABEL);
  });
});

describe("parseProcessingHierarchy / merge", () => {
  it("falls back to default on empty", () => {
    expect(parseProcessingHierarchy("")).toEqual(DEFAULT_PROCESSING_MACHINE_HIERARCHY);
    expect(parseProcessingHierarchy("not-json")).toEqual(DEFAULT_PROCESSING_MACHINE_HIERARCHY);
  });

  it("keeps Others at the end", () => {
    const parsed = parseProcessingHierarchy(JSON.stringify(["A", "Others", "B"]));
    expect(parsed[parsed.length - 1]).toBe(OTHERS_MACHINE_LABEL);
    expect(parsed.filter((x) => x === OTHERS_MACHINE_LABEL)).toHaveLength(1);
  });

  it("merges only truly new discovered machines", () => {
    const merged = mergeDiscoveredMachines(
      ["Thermo Scientific", "Sysmex XP-300", "Others"],
      ["Sysmex", "Brand New Analyzer"],
    );
    expect(merged).toContain("Brand New Analyzer");
    expect(merged.filter((m) => m === "Sysmex").length).toBe(0);
    expect(merged[merged.length - 1]).toBe(OTHERS_MACHINE_LABEL);
  });
});

describe("buildProcessingBoard", () => {
  const hier = DEFAULT_PROCESSING_MACHINE_HIERARCHY;
  const regId = "reg-1";
  const tubeId = "tube-1";
  const testThermo = "test-urea";
  const testSysmex = "test-cbc";
  const testBiorad = "test-hba1c";
  const paramUrea = "p-urea";
  const paramWbc = "p-wbc";
  const paramHba = "p-hba";

  const baseReg = {
    id: regId,
    invoice_number: "2612050001",
    patient_name: "Demo Patient",
    title: "Mr.",
    gender: "Male",
    dob: "1990-01-01",
    age_text: "36 Y",
    status: "sample_accepted",
    bill_cancelled: false,
    cancelled_tests: [],
    repeat_tests: [],
  };

  const tube = {
    id: tubeId,
    registration_id: regId,
    status: "accepted",
    accepted_at: "2026-12-05T08:00:00.000Z",
    suffix: "A",
    sample_type: "Whole Blood",
    tube_type: "EDTA",
    tube_color: "purple",
    sample_uid: "S2612050001A",
    test_ids: [testThermo, testSysmex, testBiorad],
  };

  const testsMap = {
    [testThermo]: {
      test_name: "Urea",
      instrument_name: "Thermo Scientific",
      is_outsourced: false,
    },
    [testSysmex]: {
      test_name: "CBC",
      instrument_name: "Sysmex XP-300",
      is_outsourced: false,
    },
    [testBiorad]: {
      test_name: "HbA1c",
      instrument_name: "BioRad D-10",
      is_outsourced: false,
    },
  };

  function paramMap(testId: string, paramId: string, name: string) {
    return {
      [testId]: [
        {
          test_id: testId,
          parameter_id: paramId,
          display_order: 1,
          is_subheader: false,
          report_test_parameters: {
            id: paramId,
            param_code: name,
            parameter_name: name,
            unit: "",
            is_calculated: false,
            calculation_formula: [],
            send_for_interface: true,
          },
        },
      ],
    };
  }

  const testParamsMap = {
    ...paramMap(testThermo, paramUrea, "Urea"),
    ...paramMap(testSysmex, paramWbc, "WBC"),
    ...paramMap(testBiorad, paramHba, "HbA1c"),
  };

  it("lists a multi-machine tube under every pending machine including lower priority", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [tube],
      patientResults: [],
      testsMap,
      testParamsMap,
      hierarchy: hier,
    });

    expect(board.totalTubes).toBe(1);
    expect(board.machines.map((m) => m.machineName)).toEqual([
      "Thermo Scientific",
      "Sysmex XP-300",
      "BioRad D-10",
    ]);
    const thermo = board.machines[0].tubes[0];
    expect(thermo.lastProcessedMachine).toBeNull();
    expect(thermo.nextMachines).toEqual(["Sysmex XP-300", "BioRad D-10"]);
    expect(thermo.pendingTests.map((t) => t.testId)).toEqual([testThermo]);
    expect(thermo.tubeType).toBe("EDTA");
    expect(thermo.tubeColor).toBe("purple");
    expect(thermo.interfaceStatus).toBe("waiting");
    expect(board.machines[1].tubes[0].pendingTests.map((t) => t.testId)).toEqual([
      testSysmex,
    ]);
    expect(board.machines[2].tubes[0].pendingTests.map((t) => t.testId)).toEqual([
      testBiorad,
    ]);
  });

  it("shows Processing in machine after interface query", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [tube],
      patientResults: [],
      testsMap,
      testParamsMap,
      hierarchy: hier,
      orders: [
        {
          sample_id: "2612050001A",
          status: "in_progress",
          tests: [{ code: "UREA", machine_id: "Thermo Scientific", status: "pending" }],
        },
      ],
      interfaceLogs: [
        {
          sample_id: "2612050001A",
          machine_id: "Thermo",
          event_type: "query_tests",
          direction: "outgoing",
        },
      ],
    });
    const card = board.machines[0].tubes[0];
    expect(card.interfaceStatus).toBe("processing");
    expect(card.interfaceStatusLabel).toContain("Processing in");
  });

  it("shows Results arrived when interface posts values still pending entry", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [tube],
      patientResults: [
        {
          registration_id: regId,
          test_id: testThermo,
          parameter_id: paramUrea,
          status: "pending",
          result_value: "28",
          is_from_interface: true,
          entered_by: "INTERFACE",
        },
      ],
      testsMap,
      testParamsMap,
      hierarchy: hier,
      interfaceLogs: [
        {
          sample_id: "2612050001A",
          machine_id: "Thermo Scientific",
          event_type: "submit_results",
          direction: "incoming",
        },
      ],
    });
    expect(board.machines[0].machineName).toBe("Thermo Scientific");
    expect(board.machines[0].tubes[0].interfaceStatus).toBe("results_arrived");
  });

  it("keeps remaining machines listed after Thermo results with last-processed hint", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [tube],
      patientResults: [
        {
          registration_id: regId,
          test_id: testThermo,
          parameter_id: paramUrea,
          status: "entered",
          result_value: "28",
        },
      ],
      testsMap,
      testParamsMap,
      hierarchy: hier,
    });

    expect(board.machines.map((m) => m.machineName)).toEqual([
      "Sysmex XP-300",
      "BioRad D-10",
    ]);
    const card = board.machines[0].tubes[0];
    expect(card.lastProcessedMachine).toBe("Thermo Scientific");
    expect(card.lastProcessedOutcome).toBe("results_entered");
    expect(card.nextMachines).toEqual(["BioRad D-10"]);
  });

  it("marks last processed as results entered for manual entry", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [tube],
      patientResults: [
        {
          registration_id: regId,
          test_id: testThermo,
          parameter_id: paramUrea,
          status: "entered",
          result_value: "28",
          is_from_interface: false,
          entered_by: "Lab Tech",
        },
      ],
      testsMap,
      testParamsMap,
      hierarchy: hier,
    });
    const card = board.machines[0].tubes[0];
    expect(card.lastProcessedMachine).toBe("Thermo Scientific");
    expect(card.lastProcessedOutcome).toBe("results_entered");
  });

  it("shows only the single required machine when tube needs one analyzer", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [
        {
          ...tube,
          test_ids: [testSysmex],
        },
      ],
      patientResults: [],
      testsMap,
      testParamsMap,
      hierarchy: hier,
    });

    expect(board.machines).toHaveLength(1);
    expect(board.machines[0].machineName).toBe("Sysmex XP-300");
    expect(board.machines[0].tubes[0].lastProcessedMachine).toBeNull();
    expect(board.machines[0].tubes[0].nextMachines).toEqual([]);
  });

  it("drops the tube when all machines are done", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [tube],
      patientResults: [
        {
          registration_id: regId,
          test_id: testThermo,
          parameter_id: paramUrea,
          status: "entered",
          result_value: "28",
        },
        {
          registration_id: regId,
          test_id: testSysmex,
          parameter_id: paramWbc,
          status: "entered",
          result_value: "7.1",
        },
        {
          registration_id: regId,
          test_id: testBiorad,
          parameter_id: paramHba,
          status: "entered",
          result_value: "5.4",
        },
      ],
      testsMap,
      testParamsMap,
      hierarchy: hier,
    });
    expect(board.totalTubes).toBe(0);
    expect(board.machines).toHaveLength(0);
  });

  it("ignores non-accepted tubes", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [{ ...tube, status: "collected" }],
      patientResults: [],
      testsMap,
      testParamsMap,
      hierarchy: hier,
    });
    expect(board.totalTubes).toBe(0);
  });

  it("respects custom hierarchy order", () => {
    const custom = ["BioRad D-10", "Sysmex XP-300", "Thermo Scientific", "Others"];
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [tube],
      patientResults: [],
      testsMap,
      testParamsMap,
      hierarchy: custom,
    });
    expect(board.machines[0].machineName).toBe("BioRad D-10");
    expect(hierarchyIndex("BioRad D-10", custom)).toBe(0);
  });

  it("routes blank/unknown instrument tests to Others so nothing is missed", () => {
    const hbsag = "test-hbsag";
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [
        {
          ...tube,
          test_ids: [testThermo, hbsag],
        },
      ],
      patientResults: [],
      testsMap: {
        ...testsMap,
        [hbsag]: {
          test_name: "HBsAg",
          instrument_name: "",
          is_outsourced: false,
        },
      },
      testParamsMap: {
        ...testParamsMap,
        [hbsag]: [
          {
            is_subheader: false,
            report_test_parameters: {
              id: "p-hbsag",
              is_calculated: false,
              calculation_formula: [],
            },
          },
        ],
      },
      hierarchy: hier,
    });

    expect(board.totalTubes).toBe(1);
    expect(board.machines.map((m) => m.machineName)).toEqual([
      "Thermo Scientific",
      "Others",
    ]);
    const others = board.machines.find((m) => m.machineName === "Others");
    expect(others?.tubes[0].pendingTests.map((t) => t.testName)).toEqual(["HBsAg"]);
    expect(others?.tubes[0].invoiceNumber).toBe("2612050001");
  });

  it("sorts tubes under a machine by ascending invoice number", () => {
    const older = { ...baseReg, id: "reg-old", invoice_number: "2612050001" };
    const newer = { ...baseReg, id: "reg-new", invoice_number: "2612050009" };
    const board = buildProcessingBoard({
      registrations: [newer, older],
      tubes: [
        { ...tube, id: "t-new", registration_id: "reg-new", test_ids: [testSysmex] },
        { ...tube, id: "t-old", registration_id: "reg-old", test_ids: [testSysmex] },
      ],
      patientResults: [],
      testsMap,
      testParamsMap,
      hierarchy: hier,
    });
    expect(board.machines[0].machineName).toBe("Sysmex XP-300");
    expect(board.machines[0].tubes.map((t) => t.invoiceNumber)).toEqual([
      "2612050001",
      "2612050009",
    ]);
  });

  it("routes master-outsourced tests to Outsourced section with lab caption", () => {
    const outId = "test-out";
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [{ ...tube, test_ids: [testSysmex, outId] }],
      patientResults: [],
      testsMap: {
        ...testsMap,
        [outId]: {
          test_name: "Double Marker",
          instrument_name: "Sysmex XP-300",
          is_outsourced: true,
          outsourced_caption: "Referral Lab XYZ",
        },
      },
      testParamsMap: {
        ...testParamsMap,
        [outId]: [
          {
            is_subheader: false,
            report_test_parameters: {
              id: "p-out",
              is_calculated: false,
              calculation_formula: [],
            },
          },
        ],
      },
      hierarchy: hier,
    });

    expect(board.machines).toHaveLength(1);
    expect(board.machines[0].machineName).toBe("Sysmex XP-300");
    expect(board.machines[0].tubes[0].pendingTests.map((t) => t.testId)).toEqual([
      testSysmex,
    ]);
    expect(board.totalOutsourced).toBe(1);
    expect(board.outsourced[0].testName).toBe("Double Marker");
    expect(board.outsourced[0].labName).toBe("Referral Lab XYZ");
  });

  it("routes manually outsourced (snip) tests away from the machine to Outsourced", () => {
    const board = buildProcessingBoard({
      registrations: [baseReg],
      tubes: [{ ...tube, test_ids: [testThermo, testSysmex] }],
      patientResults: [],
      testsMap,
      testParamsMap,
      snips: [
        {
          registration_id: regId,
          test_id: testThermo,
          outsource_status: "sent",
          outsourced_lab_name: "Metropol",
          result_mode: "manual",
        },
      ],
      hierarchy: hier,
    });

    // Thermo was snipped → not under Thermo; tube waits at Sysmex only
    expect(board.machines).toHaveLength(1);
    expect(board.machines[0].machineName).toBe("Sysmex XP-300");
    expect(board.machines[0].tubes[0].pendingTests.map((t) => t.testId)).toEqual([
      testSysmex,
    ]);
    expect(board.outsourced).toHaveLength(1);
    expect(board.outsourced[0].testId).toBe(testThermo);
    expect(board.outsourced[0].labName).toBe("Metropol");
    expect(board.outsourced[0].outsourceStatus).toBe("sent");
  });

  it("sorts outsourced lines by ascending invoice after machines", () => {
    const older = { ...baseReg, id: "reg-old", invoice_number: "2612040001" };
    const newer = { ...baseReg, id: "reg-new", invoice_number: "2612050002" };
    const outId = "test-out";
    const board = buildProcessingBoard({
      registrations: [newer, older],
      tubes: [
        {
          ...tube,
          id: "t-new",
          registration_id: "reg-new",
          test_ids: [outId],
        },
        {
          ...tube,
          id: "t-old",
          registration_id: "reg-old",
          test_ids: [outId],
        },
      ],
      patientResults: [],
      testsMap: {
        [outId]: {
          test_name: "Hb Electrophoresis",
          is_outsourced: true,
          outsourced_caption: "Specialty Lab",
        },
      },
      testParamsMap: {
        [outId]: [
          {
            is_subheader: false,
            report_test_parameters: {
              id: "p-hb",
              is_calculated: false,
              calculation_formula: [],
            },
          },
        ],
      },
      hierarchy: hier,
    });
    expect(board.totalTubes).toBe(0);
    expect(board.machines).toHaveLength(0);
    expect(board.outsourced.map((o) => o.invoiceNumber)).toEqual([
      "2612040001",
      "2612050002",
    ]);
  });
});

describe("testHasPendingResults", () => {
  it("returns false when all params entered", () => {
    expect(
      testHasPendingResults({
        registrationId: "r1",
        testId: "t1",
        testsMap: { t1: { is_outsourced: false } },
        testParamsMap: {
          t1: [
            {
              is_subheader: false,
              report_test_parameters: {
                id: "p1",
                is_calculated: false,
                calculation_formula: [],
              },
            },
          ],
        },
        patientResults: [
          {
            registration_id: "r1",
            test_id: "t1",
            parameter_id: "p1",
            status: "entered",
          },
        ],
      }),
    ).toBe(false);
  });
});
