import type { Metadata } from "next";
import "katex/dist/katex.min.css";
import { LearnApp } from "./learn-app";

export const metadata: Metadata = {
  title: "Learn · Mock Test Studio",
  description: "Upload your slides, browse them by topic, and quiz yourself on the ones you choose.",
};

export default function LearnPage() {
  return <LearnApp />;
}
