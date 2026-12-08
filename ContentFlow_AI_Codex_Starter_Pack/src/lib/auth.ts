import { getDatabase } from "@/db/client";
import { createAuth, productionSignupEnabled } from "@/lib/auth-config";

export const auth = createAuth(getDatabase());
export { productionSignupEnabled };