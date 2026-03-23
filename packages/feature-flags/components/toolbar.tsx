import { VercelToolbar } from "@vercel/toolbar/next";
import type { JSX } from "react";
import { keys } from "../keys";

export const Toolbar = (): JSX.Element | null =>
	keys().FLAGS_SECRET ? <VercelToolbar /> : null;
