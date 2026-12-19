import type { Metadata } from "next";
import AuthPage from "@/features/AuthPage";

export const metadata: Metadata = {
  title: "Log in | Coinframe",
  robots: { index: false, follow: false },
};

export default function Page() {
  return <AuthPage mode="login" />;
}
