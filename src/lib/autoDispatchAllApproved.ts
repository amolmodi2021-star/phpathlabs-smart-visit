import { supabase } from "@/integrations/supabase/client";

/** True when this registration still has an approved test that has not been dispatched. */
export async function registrationHasUnsentApprovedTests(registrationId: string): Promise<boolean> {
  const [{ data: results }, { data: snips }] = await Promise.all([
    supabase.from("patient_results").select("test_id").eq("registration_id", registrationId).eq("status", "approved").limit(1),
    supabase.from("outsourced_test_snips").select("test_id").eq("registration_id", registrationId).eq("outsource_status", "approved").limit(1),
  ]);
  return (results || []).length > 0 || (snips || []).length > 0;
}
