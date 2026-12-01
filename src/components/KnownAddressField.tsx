import { useEffect, useState } from "react";
import { MapPin, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fetchAddressesForMobile, mobileLast10, normalizeAddress, type KnownAddress } from "@/lib/knownAddresses";

interface KnownAddressFieldProps {
  /** Dialog is open. Lookup runs only while this is true. */
  active: boolean;
  mobile: string;
  address: string;
  onAddressChange: (value: string) => void;
  /** Fired when a saved address is chosen. */
  onPickKnown?: (opt: KnownAddress) => void;
}

/**
 * Same address picker as Add New Home Visit: saved addresses for the mobile, or a new one.
 */
export default function KnownAddressField({
  active,
  mobile,
  address,
  onAddressChange,
  onPickKnown,
}: KnownAddressFieldProps) {
  const mobile10 = mobileLast10(mobile);
  const [knownAddresses, setKnownAddresses] = useState<KnownAddress[]>([]);
  const [loadingAddresses, setLoadingAddresses] = useState(false);
  /** null = not chosen yet; "__new__" = typing a new address; else the selected known address */
  const [addressChoice, setAddressChoice] = useState<string | null>(null);

  useEffect(() => {
    if (!active || mobile10.length !== 10) {
      setKnownAddresses([]);
      setAddressChoice(null);
      setLoadingAddresses(false);
      return;
    }
    let cancelled = false;
    setLoadingAddresses(true);
    setAddressChoice(null);
    (async () => {
      try {
        const list = await fetchAddressesForMobile(mobile10);
        if (cancelled) return;
        setKnownAddresses(list);
        setAddressChoice(list.length === 0 ? "__new__" : null);
      } finally {
        if (!cancelled) setLoadingAddresses(false);
      }
    })();
    return () => { cancelled = true; };
  }, [active, mobile10]);

  const selectKnownAddress = (opt: KnownAddress) => {
    setAddressChoice(opt.address);
    onAddressChange(opt.address);
    onPickKnown?.(opt);
  };

  const chooseNewAddress = () => {
    setAddressChoice("__new__");
    onAddressChange("");
  };

  return (
    <div className="space-y-2">
      <Label>Address *</Label>
      {mobile10.length !== 10 && (
        <p className="text-xs text-muted-foreground">Enter a 10-digit mobile to load saved addresses.</p>
      )}
      {mobile10.length === 10 && loadingAddresses && (
        <p className="text-xs text-muted-foreground">Looking up addresses for this mobile…</p>
      )}
      {mobile10.length === 10 && !loadingAddresses && knownAddresses.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">Select an address for this visit:</p>
          <div className="border rounded-md max-h-40 overflow-y-auto divide-y">
            {knownAddresses.map((opt) => {
              const selected = addressChoice === opt.address;
              return (
                <button
                  key={opt.address}
                  type="button"
                  className={`w-full text-left px-3 py-2 text-sm transition-colors flex gap-2 items-start ${
                    selected ? "bg-primary/10 ring-1 ring-inset ring-primary/30" : "hover:bg-accent"
                  }`}
                  onClick={() => selectKnownAddress(opt)}
                >
                  <MapPin className={`h-3.5 w-3.5 mt-0.5 shrink-0 ${selected ? "text-primary" : "text-muted-foreground"}`} />
                  <span className="min-w-0">
                    <span className="block font-medium uppercase leading-snug">{opt.address}</span>
                    {(opt.patientName || opt.source) && (
                      <span className="text-[11px] text-muted-foreground">
                        {[opt.patientName, opt.source].filter(Boolean).join(" 뿯½ ")}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <Button
            type="button"
            size="sm"
            variant={addressChoice === "__new__" ? "default" : "outline"}
            className="h-8 text-xs gap-1"
            onClick={chooseNewAddress}
          >
            <Plus className="h-3.5 w-3.5" />
            Add new address
          </Button>
        </div>
      )}
      {(addressChoice === "__new__" || (mobile10.length === 10 && !loadingAddresses && knownAddresses.length === 0) || (addressChoice && addressChoice !== "__new__")) && (
        <Textarea
          value={address}
          onChange={(e) => {
            const v = e.target.value.toUpperCase();
            onAddressChange(v);
            if (addressChoice && addressChoice !== "__new__" && normalizeAddress(v) !== addressChoice) {
              setAddressChoice("__new__");
            }
          }}
          rows={2}
          className="uppercase"
          placeholder={addressChoice === "__new__" || knownAddresses.length === 0 ? "Enter visit address" : undefined}
          readOnly={!!addressChoice && addressChoice !== "__new__"}
          required
        />
      )}
      {addressChoice && addressChoice !== "__new__" && (
        <button
          type="button"
          className="text-xs text-primary hover:underline"
          onClick={() => setAddressChoice("__new__")}
        >
          Edit this address
        </button>
      )}
    </div>
  );
}
