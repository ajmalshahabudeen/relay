import { auth } from "@workspace/auth/auth";
import { toNextJsHandler } from "@workspace/auth/next-js";

export const { GET, POST } = toNextJsHandler(auth);
