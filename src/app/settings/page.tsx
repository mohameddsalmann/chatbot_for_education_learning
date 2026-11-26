import { cookies } from "next/headers";
import { Settings } from "@/components/settings";
import { languageName } from "@/lib/locale";

export default async function SettingsPage({ searchParams }: { searchParams?: Promise<{ token?: string }> }) {
  const prefs = await cookies();
  const params = searchParams ? await searchParams : undefined;
  const theme = prefs.get("fis_theme")?.value;
  const resetToken = typeof params?.token === "string" && params.token.trim().length >= 8 ? params.token.trim() : undefined;
  return <Settings lang={languageName(prefs.get("fis_language")?.value)} theme={theme==="light"||theme==="dark"?theme:"system"} resetToken={resetToken} />;
}
