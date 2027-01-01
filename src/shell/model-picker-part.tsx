"use client";

import type { ComponentProps } from "react";
import { lazyPart } from "@/kernel/lazypart";
import type { ModelPicker as ModelPickerFn } from "./ModelPicker";

/** The model picker, fetched when it is opened or when the browser is idle (lazy-parts.tsx). */
export const ModelPicker = lazyPart<ComponentProps<typeof ModelPickerFn>>(() => import("./ModelPicker").then((m) => ({ default: m.ModelPicker })));
