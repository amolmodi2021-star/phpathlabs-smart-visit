import RefreshButton from "@/components/lims/RefreshButton";
import { useState, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLimsPipelineRealtime } from "@/hooks/useLimsPipelineRealtime";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Search, Loader2, AlertTriangle, Eye } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import InvoicePreview from "./InvoicePreview";
import { logPaymentTransaction } from "@/lib/paymentTransactions";
import { capAmountToRemaining, remainingDue, sumPaymentEntries } from "@/lib/billPayment";
import { patientDisplayName } from "@/lib/patientDisplayName";
import { useLimsTabActive } from "@/lib/limsTabActive";

const PAYMENT_MODES = ["Cash", "GPay", "Paytm", "Credit Card", "NEFT"];
const PAGE_SIZE = 50;

const DuePayments = () => {
  const queryClient = useQueryClient();
  const tabActive = useLimsTabActive();
  useLimsPipelineRealtime("due");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(0);
  const [collectOpen, setCollectOpen] = useState(false);
  const [selected, setSelected] = useState<any>(null);
  const [selectedModes, setSelectedModes] = useState<Set<string>>(new Set());
  const [modeAmounts, setModeAmounts] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [badDebtConfirm, setBadDebtConfirm] = useState<any>(null);
  const [invoiceData, setInvoiceData] = useState<any>(null);

  useEffect(() => {
    const t = setTimeout(() => { setDebouncedSearch(search); setPage(0); }, 400);
    return () => clearTimeout(t);
  }, [search]);

  const buildBaseQuery = (countOnly = false) => {
    let q = supabase
      .from("patient_registrations")
      .select(
        countOnly
          ? "id"
          : "id, invoice_number, patient_name, mobile_number, doctor_name, created_at, net_amount, paid_amount, due_amount, payments, is_bad_debt, bill_cancelled, title, gender, dob, email, address, umr_number, visit_type, tests, gross_amount, discount_amount, home_visit_charges, final_amount, refund_amount, refund_mode, refund_date, cancelled_tests, global_discount_type, global_discount_value, remarks, registered_by",
        countOnly ? { count: "exact", head: true } : undefined,
      )
      .gt("due_amount", 0)
      .eq("is_bad_debt", false)
      .eq("bill_cancelled", false)
      .neq("visit_type", "pickup_point");

    if (debouncedSearch.trim()) {
      q = q.or(`patient_name.ilike.%${debouncedSearch.trim()}%,mobile_number.ilike.%${debouncedSearch.trim()}%,invoice_number.ilike.%${debouncedSearch.trim()}%`);
    }
    return q;
  };

  const { data: count = 0 } = useQuery({
    queryKey: ["lims-due-payments-count", debouncedSearch],
    queryFn: async () => {
      const { count, error } = await buildBaseQuery(true);
      if (error) throw error;
      return count || 0;
    },
    enabled: tabActive,
  });

  const { data: patients = [], isLoading } = useQuery({
    queryKey: ["lims-due-payments", debouncedSearch, page],
    queryFn: async () => {
      const { data, error } = await buildBaseQuery(false)
        .order("created_at", { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      return data || [];
    },
    enabled: tabActive,
  });

  const totalPages = Math.max(1, Math.ceil(count / PAGE_SIZE));

  const openCollect = (p: any) => {
    setSelected(p);
    setSelectedModes(new Set());
    setModeAmounts({});
    setCollectOpen(true);
  };

  const toggleMode = (mode: string) => {
    setSelectedModes(prev => {
      const next = new Set(prev);
      if (next.has(mode)) {
        next.delete(mode);
        setModeAmounts(prev => {
          const copy = { ...prev };
          delete copy[mode];
          return copy;
        });
      } else {
        next.add(mode);
        setModeAmounts(prev => ({ ...prev, [mode]: 0 }));
      }
      return next;
    });
  };

  const totalPaying = Object.entries(modeAmounts)
    .filter(([mode]) => selectedModes.has(mode))
    .reduce((sum, [, val]) => sum + (val || 0), 0);

  const handleModeAmountChange = (mode: string, val: string) => {
    const num = parseFloat(val) || 0;
    const othersTotal = Object.entries(modeAmounts)
      .filter(([m]) => m !== mode && selectedModes.has(m))
      .reduce((sum, [, v]) => sum + (v || 0), 0);
    const liveDue = remainingDue(Number(selected?.final_amount || 0), Number(selected?.paid_amount || 0));
    const maxForThis = Math.max(0, liveDue - othersTotal);
    setModeAmounts(prev => ({ ...prev, [mode]: Math.min(num, maxForThis) }));
  };

  const handleCollect = async () => {
    if (!selected) return;
    if (selectedModes.size === 0) {
      toast.error("Select at least one payment mode");
      return;
    }
    setSaving(true);
    try {
      const { data: live, error: liveErr } = await supabase
        .from("patient_registrations")
        .select("id, payments, paid_amount, due_amount, final_amount")
        .eq("id", selected.id)
        .single();
      if (liveErr) throw liveErr;
      if (!live) throw new Error("Bill not found");

      const finalAmount = Number(live.final_amount || 0);
      const paidSoFar = Number(live.paid_amount || 0);
      const dueNow = remainingDue(finalAmount, paidSoFar);
      if (dueNow <= 0) {
        throw new Error("This bill has no remaining due");
      }

      const collectTotal = capAmountToRemaining(totalPaying, paidSoFar, finalAmount);
      if (collectTotal <= 0 || collectTotal > dueNow) {
        throw new Error(`Total must be between ₹1 and ₹${dueNow}`);
      }
      if (totalPaying > dueNow) {
        throw new Error(`Payment cannot exceed the remaining due of ₹${dueNow}`);
      }

      const existingPayments = Array.isArray(live.payments) ? live.payments : [];
      const now = new Date().toISOString();
      const newEntries = Array.from(selectedModes)
        .filter(mode => (modeAmounts[mode] || 0) > 0)
        .map(mode => ({ mode, amount: modeAmounts[mode], date: now }));

      if (newEntries.length === 0) {
        toast.error("Enter amount for at least one payment mode");
        setSaving(false);
        return;
      }

      const newPaid = paidSoFar + collectTotal;
      if (newPaid > finalAmount + 0.01) {
        throw new Error(`Payment cannot exceed the bill value of ₹${finalAmount}`);
      }
      const newDue = remainingDue(finalAmount, newPaid);
      const newPayments = [...existingPayments, ...newEntries];
      if (sumPaymentEntries(newPayments) > finalAmount + 0.01) {
        throw new Error(`Payment cannot exceed the bill value of ₹${finalAmount}`);
      }

      const { data: updated, error } = await supabase
        .from("patient_registrations")
        .update({
          payments: newPayments,
          paid_amount: newPaid,
          due_amount: newDue,
        })
        .eq("id", selected.id)
        .gte("due_amount", collectTotal)
        .select("id");

      if (error) throw error;
      if (!updated || updated.length === 0) {
        throw new Error("This bill was already collected or the due changed. Refresh and try again.");
      }
      toast.success("Payment collected successfully");
      setCollectOpen(false);
      setInvoiceData({
        ...selected,
        payments: newPayments,
        paid_amount: newPaid,
        due_amount: newDue,
      });
      // Log due collection transaction — use "old_due_recovered" if original bill is from a previous day
      const todayStr = format(new Date(), "dd-MM-yyyy");
      const invDateStr = (selected.invoice_number && /^\d{6}/.test(selected.invoice_number))
        ? `${selected.invoice_number.slice(4,6)}-${selected.invoice_number.slice(2,4)}-20${selected.invoice_number.slice(0,2)}`
        : todayStr;
      const isCrossDay = invDateStr !== todayStr;
      logPaymentTransaction({
        registration_id: selected.id,
        invoice_number: selected.invoice_number,
        patient_name: selected.patient_name,
        transaction_type: isCrossDay ? "old_due_recovered" : "due_collection",
        direction: "in",
        payments: newEntries,
        total_amount: collectTotal,
        // Delta-only for bill figures; Due is negative so Daily Report Due nets
        // with the frozen Registration Due (collections were clearing that balance).
        gross_amount: 0,
        discount_amount: 0,
        final_amount: 0,
        paid_amount: 0,
        due_amount: -collectTotal,
      });
      queryClient.invalidateQueries({ queryKey: ["lims-due-payments"] });
      queryClient.invalidateQueries({ queryKey: ["lims-dispatch"] });
      queryClient.invalidateQueries({ queryKey: ["lims-registrations"] });
    } catch (e: any) {
      toast.error(e.message || "Failed to collect payment");
    } finally {
      setSaving(false);
    }
  };

  const handleMarkBadDebt = async (p: any) => {
    try {
      const { error } = await supabase
        .from("patient_registrations")
        .update({ is_bad_debt: true })
        .eq("id", p.id);
      if (error) throw error;
      toast.success("Marked as bad debt");
      setBadDebtConfirm(null);
      queryClient.invalidateQueries({ queryKey: ["lims-due-payments"] });
      queryClient.invalidateQueries({ queryKey: ["lims-bad-debts"] });
    } catch (e: any) {
      toast.error(e.message || "Failed to mark as bad debt");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <div className="flex items-center gap-2 max-w-md flex-1">
          <Search className="h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search by name, mobile, invoice..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <RefreshButton
          queryKeys={["lims-due-payments", "lims-bad-debts", "lims-dispatch", "lims-registrations"]}
          className="ml-auto"
        />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : patients.length === 0 ? (
        <p className="text-muted-foreground text-center py-8">No due payments found.</p>
      ) : (
        <div className="border rounded-lg">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Invoice #</TableHead>
                <TableHead>Patient Name</TableHead>
                <TableHead>Mobile</TableHead>
                <TableHead>Doctor</TableHead>
                <TableHead>Registration Date</TableHead>
                <TableHead className="text-right">Net Amount</TableHead>
                <TableHead className="text-right">Paid</TableHead>
                <TableHead className="text-right">Due</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {patients.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="font-mono text-xs">{p.invoice_number}</TableCell>
                  <TableCell className="font-medium">{patientDisplayName(p)}</TableCell>
                  <TableCell>{p.mobile_number}</TableCell>
                  <TableCell>{p.doctor_name || "-"}</TableCell>
                  <TableCell>{format(new Date(p.created_at), "dd-MM-yyyy hh:mm a")}</TableCell>
                  <TableCell className="text-right">₹{(p.net_amount || 0) + (p.home_visit_charges || 0)}</TableCell>
                  <TableCell className="text-right">₹{p.paid_amount}</TableCell>
                  <TableCell className="text-right">
                    <Badge variant="destructive">₹{p.due_amount}</Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1">
                      <Button size="sm" variant="outline" title="View / Share Invoice" onClick={() => setInvoiceData(p)}>
                        <Eye className="h-4 w-4" />
                      </Button>
                      <Button size="sm" onClick={() => openCollect(p)}>Collect</Button>
                      <Button size="sm" variant="outline" onClick={() => setBadDebtConfirm(p)}>
                        Bad Debt
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-3">
          <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(p => p - 1)}>Prev</Button>
          <span className="text-sm text-muted-foreground">Page {page + 1} of {totalPages} ({count} total)</span>
          <Button variant="outline" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage(p => p + 1)}>Next</Button>
        </div>
      )}

      {/* Collect Payment Dialog */}
      <Dialog open={collectOpen} onOpenChange={setCollectOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Collect Payment</DialogTitle>
          </DialogHeader>
          {selected && (
            <div className="space-y-4">
              <div className="text-sm space-y-1">
                <p><strong>{patientDisplayName(selected)}</strong></p>
                <p>Invoice: {selected.invoice_number}</p>
                <p>Bill: <span className="font-semibold">₹{Number(selected.final_amount || 0)}</span></p>
                <p>Due: <span className="text-destructive font-semibold">₹{remainingDue(Number(selected.final_amount || 0), Number(selected.paid_amount || 0))}</span></p>
              </div>
              <div className="space-y-2">
                <Label>Payment Mode(s)</Label>
                <div className="grid grid-cols-3 gap-2">
                  {PAYMENT_MODES.map((mode) => (
                    <label key={mode} className="flex items-center gap-2 text-sm cursor-pointer">
                      <Checkbox
                        checked={selectedModes.has(mode)}
                        onCheckedChange={() => toggleMode(mode)}
                      />
                      {mode}
                    </label>
                  ))}
                </div>
              </div>
              {Array.from(selectedModes).map((mode) => (
                <div key={mode} className="space-y-1">
                  <Label>{mode} Amount (₹)</Label>
                  <Input
                    type="number"
                    value={modeAmounts[mode] || ""}
                    onChange={(e) => handleModeAmountChange(mode, e.target.value)}
                    min={0}
                    max={remainingDue(Number(selected.final_amount || 0), Number(selected.paid_amount || 0))}
                  />
                </div>
              ))}
              {selectedModes.size > 0 && (
                <div className="text-sm font-medium flex justify-between border-t pt-2">
                  <span>Total Paying:</span>
                  <span className={totalPaying > remainingDue(Number(selected.final_amount || 0), Number(selected.paid_amount || 0)) ? "text-destructive" : ""}>
                    ₹{totalPaying.toFixed(2)} / ₹{remainingDue(Number(selected.final_amount || 0), Number(selected.paid_amount || 0))}
                  </span>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCollectOpen(false)}>Cancel</Button>
            <Button onClick={handleCollect} disabled={saving || totalPaying <= 0 || totalPaying > remainingDue(Number(selected?.final_amount || 0), Number(selected?.paid_amount || 0))}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Collect Payment
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bad Debt Confirmation */}
      <Dialog open={!!badDebtConfirm} onOpenChange={() => setBadDebtConfirm(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-destructive" /> Mark as Bad Debt
            </DialogTitle>
          </DialogHeader>
          {badDebtConfirm && (
            <div className="space-y-2 text-sm">
              <p>Are you sure you want to mark this as bad debt?</p>
              <p><strong>{patientDisplayName(badDebtConfirm)}</strong> — Invoice: {badDebtConfirm.invoice_number}</p>
              <p>Due: <span className="text-destructive font-semibold">₹{badDebtConfirm.due_amount}</span></p>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setBadDebtConfirm(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => handleMarkBadDebt(badDebtConfirm)}>
              Confirm Bad Debt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Invoice Preview after payment */}
      <InvoicePreview
        data={invoiceData}
        open={!!invoiceData}
        onClose={() => setInvoiceData(null)}
      />
    </div>
  );
};

export default DuePayments;
