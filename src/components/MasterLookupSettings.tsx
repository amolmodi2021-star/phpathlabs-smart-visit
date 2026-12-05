import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, Trash2, Pencil, Check, X, Link, Search } from "lucide-react";
import { toast } from "sonner";
import { MASTER_LIST_PAGE_SIZE, pageRange, sanitizeIlike } from "@/lib/masterListPaging";
import PaginatedTableFooter from "@/components/ui/PaginatedTableFooter";
import { getTubeColorHex } from "@/lib/tubeColors";

interface CategoryDef {
  key: string;
  label: string;
  placeholder: string;
  mappedTo?: string;
  mappedCategory?: string;
  mappedTo2?: string;
  mappedCategory2?: string;
}

const CATEGORIES: CategoryDef[] = [
  { key: "unit", label: "Units", placeholder: "e.g. mg/dL, g/L, mmol/L" },
  { key: "machine_name", label: "Machine Names", placeholder: "e.g. Sysmex XN-1000", mappedTo: "Machine ID", mappedCategory: "machine_id" },
  { key: "outsource_lab", label: "Outsource Labs", placeholder: "e.g. SRL Diagnostics" },
  { key: "method", label: "Methods", placeholder: "e.g. Immunoturbidimetry" },
  { key: "sample_tube", label: "Sample Tubes", placeholder: "e.g. EDTA, Plain, Fluoride, Sodium Citrate", mappedTo: "Sample Type", mappedCategory: "sample_type", mappedTo2: "Tube Color", mappedCategory2: "tube_color" },
];

interface LookupItem {
  id: string;
  category: string;
  value: string;
  display_order: number;
  is_active: boolean;
  mapped_value: string | null;
  mapped_value_2: string | null;
}

const LOOKUP_LIST_COLUMNS = "id, category, value, display_order, is_active, mapped_value, mapped_value_2";
const PAGE_SIZE = MASTER_LIST_PAGE_SIZE;

function CategorySection({ category, placeholder, mappedTo, mappedTo2 }: { category: string; placeholder: string; mappedTo?: string; mappedTo2?: string }) {
  const qc = useQueryClient();
  const [newValue, setNewValue] = useState("");
  const [newMappedValue, setNewMappedValue] = useState("");
  const [newMappedValue2, setNewMappedValue2] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [editMappedValue, setEditMappedValue] = useState("");
  const [editMappedValue2, setEditMappedValue2] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(0);

  const { data: pageData, isLoading } = useQuery({
    queryKey: ["master_lookup", category, "page", appliedSearch, page],
    queryFn: async () => {
      const { from, to } = pageRange({ page, pageSize: PAGE_SIZE });
      let q = supabase
        .from("master_lookup")
        .select(LOOKUP_LIST_COLUMNS, { count: "exact" })
        .eq("category", category)
        .order("display_order")
        .order("value");
      const term = sanitizeIlike(appliedSearch);
      if (term) q = q.ilike("value", `%${term}%`);
      const { data, error, count } = await q.range(from, to);
      if (error) throw error;
      return { rows: (data || []) as LookupItem[], total: count ?? 0 };
    },
  });
  const items = pageData?.rows ?? [];
  const total = pageData?.total ?? 0;

  const runSearch = () => { setPage(0); setAppliedSearch(search.trim()); };
  const clearSearch = () => { setSearch(""); setAppliedSearch(""); setPage(0); };

  const addMutation = useMutation({
    mutationFn: async ({ value, mapped, mapped2 }: { value: string; mapped?: string; mapped2?: string }) => {
      const { error } = await supabase.from("master_lookup").insert({
        category,
        value: value.trim(),
        display_order: total,
        ...(mappedTo && mapped ? { mapped_value: mapped.trim() } : {}),
        ...(mappedTo2 && mapped2 ? { mapped_value_2: mapped2.trim() } : {}),
      } as any);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["master_lookup", category] });
      setNewValue("");
      setNewMappedValue("");
      setNewMappedValue2("");
      toast.success("Added");
    },
    onError: (e: any) => toast.error(e.message?.includes("duplicate") ? "Already exists" : e.message),
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, value, mapped, mapped2 }: { id: string; value: string; mapped?: string; mapped2?: string }) => {
      const updateData: any = { value: value.trim() };
      if (mappedTo) updateData.mapped_value = mapped?.trim() || null;
      if (mappedTo2) updateData.mapped_value_2 = mapped2?.trim() || null;
      const { error } = await supabase.from("master_lookup").update(updateData).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["master_lookup", category] });
      setEditingId(null);
      toast.success("Updated");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("master_lookup").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["master_lookup", category] });
      toast.success("Deleted");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const handleAdd = () => {
    if (!newValue.trim()) return;
    addMutation.mutate({ value: newValue, mapped: newMappedValue, mapped2: newMappedValue2 });
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-2 items-end flex-wrap">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            className="pl-8"
            placeholder={`Search ${category.replace(/_/g, " ")}...`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); runSearch(); } }}
          />
        </div>
        <Button size="sm" onClick={runSearch}>Search</Button>
        {appliedSearch && (
          <Button variant="ghost" size="sm" onClick={clearSearch}><X className="h-4 w-4 mr-1" />Clear</Button>
        )}
      </div>

      <div className="flex gap-2 items-end">
        <div className="flex-1 space-y-1">
          <label className="text-xs font-medium text-muted-foreground">{category === "machine_name" ? "Machine Name" : category === "sample_tube" ? "Sample Tube" : "Value"}</label>
          <Input
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            placeholder={placeholder}
            onKeyDown={(e) => { if (e.key === "Enter") handleAdd(); }}
          />
        </div>
        {mappedTo && (
          <div className="w-48 space-y-1">
            <label className="text-xs font-medium text-muted-foreground flex items-center gap-1">
              <Link className="h-3 w-3" /> {mappedTo}
            </label>
            <Input
              value={newMappedValue}
              onChange={(e) => setNewMappedValue(e.target.value)}
              placeholder={`e.g. ${mappedTo}`}
              onKeyDown={(e) => { if (e.key === "Enter") handleAdd(); }}
            />
          </div>
        )}
        {mappedTo2 && (
          <div className="w-40 space-y-1">
            <label className="text-xs font-medium text-muted-foreground flex items-center gap-1">
              <Link className="h-3 w-3" /> {mappedTo2}
            </label>
            <Input
              value={newMappedValue2}
              onChange={(e) => setNewMappedValue2(e.target.value)}
              placeholder={`e.g. ${mappedTo2}`}
              onKeyDown={(e) => { if (e.key === "Enter") handleAdd(); }}
            />
          </div>
        )}
        <Button onClick={handleAdd} disabled={addMutation.isPending || !newValue.trim()}>
          <Plus className="h-4 w-4 mr-1" />Add
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground py-4">No items yet.</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {items.map((item) => (
            <div key={item.id}>
              {editingId === item.id ? (
                <div className="flex items-center gap-1 flex-wrap">
                  <Input
                    className="h-8 w-40"
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") updateMutation.mutate({ id: item.id, value: editValue, mapped: editMappedValue, mapped2: editMappedValue2 });
                      if (e.key === "Escape") setEditingId(null);
                    }}
                  />
                  {mappedTo && (
                    <Input
                      className="h-8 w-36"
                      value={editMappedValue}
                      onChange={(e) => setEditMappedValue(e.target.value)}
                      placeholder={mappedTo}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") updateMutation.mutate({ id: item.id, value: editValue, mapped: editMappedValue, mapped2: editMappedValue2 });
                        if (e.key === "Escape") setEditingId(null);
                      }}
                    />
                  )}
                  {mappedTo2 && (
                    <Input
                      className="h-8 w-32"
                      value={editMappedValue2}
                      onChange={(e) => setEditMappedValue2(e.target.value)}
                      placeholder={mappedTo2}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") updateMutation.mutate({ id: item.id, value: editValue, mapped: editMappedValue, mapped2: editMappedValue2 });
                        if (e.key === "Escape") setEditingId(null);
                      }}
                    />
                  )}
                  <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => updateMutation.mutate({ id: item.id, value: editValue, mapped: editMappedValue, mapped2: editMappedValue2 })}>
                    <Check className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setEditingId(null)}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ) : (
                <Badge variant="secondary" className="gap-1.5 py-1.5 px-3 text-sm cursor-default group">
                  {item.value}
                  {mappedTo && item.mapped_value && (
                    <span className="text-muted-foreground text-xs">→ {item.mapped_value}</span>
                  )}
                  {mappedTo2 && item.mapped_value_2 && (
                    <span className="text-muted-foreground text-xs inline-flex items-center gap-1">
                      | {item.mapped_value_2}
                      {!!getTubeColorHex(item.mapped_value_2) && (
                        <span
                          className="inline-block w-3.5 h-3.5 rounded-full border border-muted-foreground/40"
                          style={{ backgroundColor: getTubeColorHex(item.mapped_value_2) }}
                          title={item.mapped_value_2}
                        />
                      )}
                    </span>
                  )}
                  <button
                    onClick={() => { setEditingId(item.id); setEditValue(item.value); setEditMappedValue(item.mapped_value || ""); setEditMappedValue2(item.mapped_value_2 || ""); }}
                    className="opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    onClick={() => deleteMutation.mutate(item.id)}
                    className="opacity-0 group-hover:opacity-100 transition-opacity text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </Badge>
              )}
            </div>
          ))}
        </div>
      )}
      <PaginatedTableFooter page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />
    </div>
  );
}

export default function MasterLookupSettings() {
  const [activeCategory, setActiveCategory] = useState(CATEGORIES[0].key);
  const active = CATEGORIES.find((c) => c.key === activeCategory) || CATEGORIES[0];

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-bold">Settings — Master Lists</h2>
      <p className="text-sm text-muted-foreground">
        Manage dropdown options used across Tests, Parameters, and Profiles. Keep your data clean and consistent.
      </p>
      <Tabs value={activeCategory} onValueChange={setActiveCategory} className="w-full">
        <TabsList className="flex flex-wrap h-auto gap-1">
          {CATEGORIES.map((c) => (
            <TabsTrigger key={c.key} value={c.key} className="text-xs">
              {c.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={active.key}>
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                {active.label}
                {active.mappedTo && (
                  <span className="text-xs font-normal text-muted-foreground ml-2">
                    (mapped to {active.mappedTo}{active.mappedTo2 ? ` & ${active.mappedTo2}` : ""})
                  </span>
                )}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <CategorySection
                key={active.key}
                category={active.key}
                placeholder={active.placeholder}
                mappedTo={active.mappedTo}
                mappedTo2={active.mappedTo2}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
