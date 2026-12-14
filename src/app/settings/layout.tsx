import { SettingsNav } from "@/components/settings/settings-nav";
import { SettingsTitle } from "@/components/settings/settings-title";

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-4 px-6 pt-8 pb-16">
        <SettingsTitle />
        <SettingsNav />
        {children}
      </div>
    </div>
  );
}
