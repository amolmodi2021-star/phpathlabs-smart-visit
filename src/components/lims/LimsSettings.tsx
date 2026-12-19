import { useState, useSyncExternalStore } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import PickupPointManager from "@/components/lims/PickupPointManager";
import ChannelManager from "@/components/lims/ChannelManager";
import InvoiceDesigner from "@/components/lims/InvoiceDesigner";
import LegacyPatientImport from "@/components/lims/LegacyPatientImport";
import CloudinaryAccountsPanel from "@/components/lims/CloudinaryAccountsPanel";
import HistoricalTrendsSettings from "@/components/lims/HistoricalTrendsSettings";
import OpenAiSettingsPanel from "@/components/lims/OpenAiSettingsPanel";
import SampleCollectionReminderSettings from "@/components/lims/SampleCollectionReminderSettings";
import GoogleReviewSettings from "@/components/lims/GoogleReviewSettings";
import ProcessingMachineSettings from "@/components/lims/ProcessingMachineSettings";
import { getLegacyImportJob, subscribeLegacyImportJob } from "@/lib/legacyImportJob";
import { SettingsPanelActiveContext, useLimsTabActive } from "@/lib/limsTabActive";

const LimsSettings = () => {
  const job = useSyncExternalStore(subscribeLegacyImportJob, getLegacyImportJob, getLegacyImportJob);
  const limsTabActive = useLimsTabActive();
  const [settingsTab, setSettingsTab] = useState("invoice_designer");
  return (
    <Tabs value={settingsTab} onValueChange={setSettingsTab} className="w-full">
      <TabsList className="w-full justify-start flex-wrap h-auto gap-1">
        <TabsTrigger value="invoice_designer">Invoice Designer</TabsTrigger>
        <TabsTrigger value="pickup">Pickup Points</TabsTrigger>
        <TabsTrigger value="channels">Channels</TabsTrigger>
        <TabsTrigger value="processing_machines">Processing Machines</TabsTrigger>
        <TabsTrigger value="sample_reminder">Sample Reminder</TabsTrigger>
        <TabsTrigger value="google_review">Google Review</TabsTrigger>
        <TabsTrigger value="historical_trends">Historical Trends</TabsTrigger>
        <TabsTrigger value="openai">OpenAI</TabsTrigger>
        <TabsTrigger value="cloudinary">Cloudinary</TabsTrigger>
        <TabsTrigger value="legacy_import">Legacy Patient Import</TabsTrigger>
      </TabsList>
      {job.importing && (
        <div className="mt-3 rounded-md border-2 border-primary bg-primary/5 px-3 py-2 text-sm font-medium">
          Legacy import running
          {job.progress?.total
            ? `: ${job.progress.processed.toLocaleString()} / ${job.progress.total.toLocaleString()}`
            : " — reading Excel…"}
          . Open the Legacy Patient Import tab for the full bar.
        </div>
      )}
      <TabsContent value="invoice_designer" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "invoice_designer"}>
          <InvoiceDesigner />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="pickup" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "pickup"}>
          <PickupPointManager />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="channels" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "channels"}>
          <ChannelManager />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="processing_machines" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "processing_machines"}>
          <ProcessingMachineSettings />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="sample_reminder" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "sample_reminder"}>
          <SampleCollectionReminderSettings />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="google_review" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "google_review"}>
          <GoogleReviewSettings />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="historical_trends" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "historical_trends"}>
          <HistoricalTrendsSettings />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="openai" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "openai"}>
          <OpenAiSettingsPanel />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="cloudinary" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "cloudinary"}>
          <div className="space-y-4">
            <CloudinaryAccountsPanel
              purpose="outsourced_pdf"
              title="Outsourced Lab PDF Cloudinary"
              description="Separate Cloudinary account for uploading lab PDFs and storing composed letterhead PDFs. Use an unsigned upload preset that allows PDF/raw uploads. Only one account can be active for this purpose."
            />
            <CloudinaryAccountsPanel
              purpose="whatsapp"
              title="WhatsApp / Cards Cloudinary (reference)"
              description="Same accounts as WhatsApp Settings. Shown here so you can confirm the WA account stays separate from outsourced PDFs. Prefer managing WA accounts under WhatsApp Settings."
            />
          </div>
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
      <TabsContent value="legacy_import" forceMount className="data-[state=inactive]:hidden">
        <SettingsPanelActiveContext.Provider value={limsTabActive && settingsTab === "legacy_import"}>
          <LegacyPatientImport />
        </SettingsPanelActiveContext.Provider>
      </TabsContent>
    </Tabs>
  );
};

export default LimsSettings;
