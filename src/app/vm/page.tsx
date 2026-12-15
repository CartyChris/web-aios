import type { Metadata } from "next";
import { FullLinux } from "./FullLinux";

export const metadata: Metadata = {
  title: "Linux - Web-AIOS",
  description: "A real Linux kernel running in your browser, full screen and on several CPUs.",
};

export default function VmPage() {
  return <FullLinux />;
}
