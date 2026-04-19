import { redirect } from "next/navigation";
export default function SettingsUsagePage() {
	redirect("/operations/usage" as never);
}
