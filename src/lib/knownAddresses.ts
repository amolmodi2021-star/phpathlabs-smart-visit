import { supabase } from "@/integrations/supabase/client";

export interface KnownAddress {
  address: string;
  patientName?: string;
  source: string;
}

export function normalizeAddress(raw: string | null | undefined): string {
  return String(raw || "").replace(/\s+/g, " ").trim().toUpperCase();
}

export function mobileLast10(raw: string | null | undefined): string {
  return String(raw || "").replace(/\D/g, "").slice(-10);
}

/** Addresses already stored for this mobile: patient master, registrations, and earlier home visits. */
export async function fetchAddressesForMobile(mobile10: string): Promise<KnownAddress[]> {
  const seen = new Set<string>();
  const out: KnownAddress[] = [];
  const add = (addr: string | null | undefined, name?: string | null, source = "") => {
    const a = normalizeAddress(addr);
    if (!a || seen.has(a)) return;
    seen.add(a);
    out.push({
      address: a,
      patientName: name ? String(name).replace(/\s+/g, " ").trim().toUpperCase() : undefined,
      source,
    });
  };

  const [pmRes, regRes, estRes] = await Promise.all([
    supabase
      .from("patient_master")
      .select("address, patient_name")
      .ilike("mobile_number", `%${mobile10}%`)
      .limit(50),
    supabase
      .from("patient_registrations")
      .select("address, patient_name")
      .ilike("mobile_number", `%${mobile10}%`)
      .eq("bill_cancelled", false)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("estimates")
      .select("patient_name, whatsapp_number, home_visits(address)")
      .ilike("whatsapp_number", `%${mobile10}%`)
      .order("created_at", { ascending: false })
      .limit(40),
  ]);

  (pmRes.data || []).forEach((p: any) => add(p.address, p.patient_name, "Patient Master"));
  (regRes.data || []).forEach((r: any) => add(r.address, r.patient_name, "Registration"));
  (estRes.data || []).forEach((e: any) => {
    const visits = Array.isArray(e.home_visits) ? e.home_visits : e.home_visits ? [e.home_visits] : [];
    visits.forEach((v: any) => add(v?.address, e.patient_name, "Prior Home Visit"));
  });

  return out;
}
