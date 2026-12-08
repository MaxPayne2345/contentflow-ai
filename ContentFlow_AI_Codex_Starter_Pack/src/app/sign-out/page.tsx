import { SignOutPanel } from "@/components/sign-out-panel";
import { requireAuthenticatedUser } from "@/lib/session";

export default async function SignOutPage() {
  await requireAuthenticatedUser();
  return <SignOutPanel />;
}