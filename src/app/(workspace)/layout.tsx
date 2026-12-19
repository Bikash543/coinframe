import "../workspace.css";
import Dashboard from "@/features/Dashboard";
export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return <Dashboard>{children}</Dashboard>;
}
