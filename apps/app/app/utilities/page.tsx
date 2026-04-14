import { auth } from "@repo/auth/server";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { ClickToChatGenerator } from "@/components/click-to-chat-generator";

const UtilitiesPage = async () => {
  const authState = await auth();

  if (!authState.userId) {
    redirect("/sign-in" as Route);
  }

  return (
    <AppShell
      description="Generate WhatsApp click-to-chat links (wa.me) without saving a number."
      title="Utilities"
      breadcrumbs={[
        { label: "Utilities", href: "/utilities" as Route },
        { label: "Click-to-Chat" },
      ]}
    >
      <ClickToChatGenerator />
    </AppShell>
  );
};

export default UtilitiesPage;
