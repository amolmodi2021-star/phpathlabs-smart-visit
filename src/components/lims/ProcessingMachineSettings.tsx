import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Loader2, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useLimsScreenActive } from "@/lib/limsTabActive";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  fetchDiscoveredInstrumentNames,
  fetchProcessingHierarchy,
  saveProcessingHierarchy,
} from "@/lib/processingFetch";
import {
  DEFAULT_PROCESSING_MACHINE_HIERARCHY,
  mergeDiscoveredMachines,
  normalizeMachineKey,
  OTHERS_MACHINE_LABEL,
} from "@/lib/processingHierarchy";
import { useMasterLookup } from "@/hooks/useMasterLookup";

function SortableMachineRow({
  id,
  label,
  index,
  locked,
  onRemove,
}: {
  id: string;
  label: string;
  index: number;
  locked?: boolean;
  onRemove?: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: locked,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-3 px-3 py-2 border-b last:border-b-0 bg-background"
    >
      <button
        type="button"
        className={`touch-none text-muted-foreground ${locked ? "cursor-not-allowed opacity-40" : "cursor-grab"}`}
        {...attributes}
        {...listeners}
        disabled={locked}
        aria-label={locked ? "Others stays at the end" : "Drag to reorder"}
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <span className="text-xs text-muted-foreground w-6 tabular-nums">#{index + 1}</span>
      <span className="flex-1 text-sm font-medium">{label}</span>
      {locked ? (
        <span className="text-[10px] text-muted-foreground">Catch-all</span>
      ) : (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-7 w-7 text-muted-foreground hover:text-destructive"
          onClick={onRemove}
          aria-label={`Remove ${label}`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      )}
    </div>
  );
}

const ProcessingMachineSettings = () => {
  const qc = useQueryClient();
  const screenActive = useLimsScreenActive();
  const [order, setOrder] = useState<string[]>([...DEFAULT_PROCESSING_MACHINE_HIERARCHY]);
  const [dirty, setDirty] = useState(false);
  const [customName, setCustomName] = useState("");
  const [pickMachine, setPickMachine] = useState("");

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const { data: saved, isLoading } = useQuery({
    queryKey: ["processing_machine_hierarchy"],
    queryFn: fetchProcessingHierarchy,
    enabled: screenActive,
  });

  const { data: discovered = [] } = useQuery({
    queryKey: ["processing_discovered_instruments"],
    queryFn: fetchDiscoveredInstrumentNames,
    enabled: screenActive,
  });

  const { data: masterMachines = [] } = useMasterLookup("machine_name", screenActive);

  useEffect(() => {
    if (saved && !dirty) {
      setOrder(saved);
    }
  }, [saved, dirty]);

  const editable = useMemo(
    () => order.filter((n) => normalizeMachineKey(n) !== normalizeMachineKey(OTHERS_MACHINE_LABEL)),
    [order],
  );

  const addableFromMaster = useMemo(() => {
    const existing = new Set(order.map(normalizeMachineKey));
    return masterMachines
      .map((m: any) => String(m.value || "").trim())
      .filter((v: string) => v && !existing.has(normalizeMachineKey(v)));
  }, [masterMachines, order]);

  const saveMut = useMutation({
    mutationFn: () => saveProcessingHierarchy(order),
    onSuccess: () => {
      setDirty(false);
      qc.invalidateQueries({ queryKey: ["processing_machine_hierarchy"] });
      qc.invalidateQueries({ queryKey: ["processing_board"] });
      qc.invalidateQueries({ queryKey: ["processing_badge_count"] });
      toast.success("Machine hierarchy saved");
    },
    onError: (err: any) => {
      toast.error(err?.message || "Failed to save hierarchy");
    },
  });

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = editable.findIndex((n) => n === active.id);
    const newIndex = editable.findIndex((n) => n === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const nextEditable = arrayMove(editable, oldIndex, newIndex);
    setOrder([...nextEditable, OTHERS_MACHINE_LABEL]);
    setDirty(true);
  };

  const removeAt = (name: string) => {
    setOrder((prev) => [
      ...prev.filter(
        (n) =>
          normalizeMachineKey(n) !== normalizeMachineKey(name) &&
          normalizeMachineKey(n) !== normalizeMachineKey(OTHERS_MACHINE_LABEL),
      ),
      OTHERS_MACHINE_LABEL,
    ]);
    setDirty(true);
  };

  const addName = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (normalizeMachineKey(trimmed) === normalizeMachineKey(OTHERS_MACHINE_LABEL)) {
      toast.message("Others is already in the list");
      return;
    }
    if (order.some((n) => normalizeMachineKey(n) === normalizeMachineKey(trimmed))) {
      toast.message("Machine already in hierarchy");
      return;
    }
    setOrder([...editable, trimmed, OTHERS_MACHINE_LABEL]);
    setDirty(true);
    setCustomName("");
    setPickMachine("");
  };

  const mergeDiscovered = () => {
    const merged = mergeDiscoveredMachines(order, discovered);
    setOrder(merged);
    setDirty(true);
    toast.message("Merged machines found on tests master");
  };

  const resetDefault = () => {
    setOrder([...DEFAULT_PROCESSING_MACHINE_HIERARCHY]);
    setDirty(true);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading hierarchy…
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h3 className="text-sm font-semibold">Processing machine hierarchy</h3>
        <p className="text-xs text-muted-foreground mt-1">
          Drag to reorder. Machines at the top get tubes first when a sample needs multiple
          analyzers. Unmatched instruments go to Others.
        </p>
      </div>

      <div className="rounded border bg-background">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={editable} strategy={verticalListSortingStrategy}>
            {editable.map((name, idx) => (
              <SortableMachineRow
                key={name}
                id={name}
                label={name}
                index={idx}
                onRemove={() => removeAt(name)}
              />
            ))}
          </SortableContext>
        </DndContext>
        <SortableMachineRow
          id={OTHERS_MACHINE_LABEL}
          label={OTHERS_MACHINE_LABEL}
          index={editable.length}
          locked
        />
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1 flex-1 min-w-[160px]">
          <Label className="text-xs text-muted-foreground">Add from machine master</Label>
          <Select value={pickMachine || undefined} onValueChange={setPickMachine}>
            <SelectTrigger className="h-8">
              <SelectValue placeholder="Select machine…" />
            </SelectTrigger>
            <SelectContent>
              {addableFromMaster.length === 0 ? (
                <SelectItem value="__none__" disabled>
                  No unused machines
                </SelectItem>
              ) : (
                addableFromMaster.map((name: string) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))
              )}
            </SelectContent>
          </Select>
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1"
          disabled={!pickMachine || pickMachine === "__none__"}
          onClick={() => addName(pickMachine)}
        >
          <Plus className="h-3.5 w-3.5" />
          Add
        </Button>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1 flex-1 min-w-[160px]">
          <Label className="text-xs text-muted-foreground">Or type a custom name</Label>
          <Input
            className="h-8"
            value={customName}
            placeholder="e.g. New Analyzer"
            onChange={(e) => setCustomName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addName(customName);
              }
            }}
          />
        </div>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1"
          disabled={!customName.trim()}
          onClick={() => addName(customName)}
        >
          <Plus className="h-3.5 w-3.5" />
          Add custom
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() => saveMut.mutate()}
          disabled={!dirty || saveMut.isPending}
        >
          {saveMut.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Save hierarchy"}
        </Button>
        <Button size="sm" variant="outline" className="gap-1" onClick={mergeDiscovered}>
          Merge from tests
        </Button>
        <Button size="sm" variant="ghost" className="gap-1" onClick={resetDefault}>
          <RotateCcw className="h-3.5 w-3.5" />
          Reset default
        </Button>
      </div>
    </div>
  );
};

export default ProcessingMachineSettings;
