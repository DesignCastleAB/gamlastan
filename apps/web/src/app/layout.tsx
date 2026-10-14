import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Gamla Stan",
  description: "A walk through Stockholm's old town, built from OpenStreetMap.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
