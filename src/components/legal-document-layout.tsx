import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { PublicLayout } from "@/components/public-site";

export interface LegalTocItem {
  id: string;
  label: string;
}

export function LegalDocumentLayout({
  title,
  effectiveDate,
  lastUpdated,
  legalEntity,
  website,
  toc,
  otherDoc,
  children,
}: {
  title: string;
  effectiveDate: string;
  lastUpdated: string;
  legalEntity: string;
  website: string;
  toc: LegalTocItem[];
  otherDoc: { to: "/terms" | "/privacy"; label: string; description: string };
  children: ReactNode;
}) {
  return (
    <PublicLayout>
      {/* Document Header */}
      <section className="border-b border-[#E5E2F5] bg-[#F7F6FC]">
        <div className="mx-auto max-w-[1160px] px-6 py-12 sm:py-16">
          <p className="text-xs font-semibold tracking-[0.1em] text-[#6039F5] uppercase">
            Legal Documentation
          </p>
          <h1 className="mt-3 text-balance font-serif text-3xl font-bold tracking-tight text-[#16132B] sm:text-5xl">
            {title}
          </h1>
          <dl className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-[#524E6E]">
            <div className="flex items-center gap-1.5">
              <dt className="font-semibold text-[#16132B]">Effective Date:</dt>
              <dd>{effectiveDate}</dd>
            </div>
            <span aria-hidden="true" className="hidden text-[#C6C0DE] sm:inline">
              ·
            </span>
            <div className="flex items-center gap-1.5">
              <dt className="font-semibold text-[#16132B]">Last Updated:</dt>
              <dd>{lastUpdated}</dd>
            </div>
            <span aria-hidden="true" className="hidden text-[#C6C0DE] sm:inline">
              ·
            </span>
            <div className="flex items-center gap-1.5">
              <dt className="font-semibold text-[#16132B]">Legal Entity:</dt>
              <dd>{legalEntity}</dd>
            </div>
            <span aria-hidden="true" className="hidden text-[#C6C0DE] sm:inline">
              ·
            </span>
            <div className="flex items-center gap-1.5">
              <dt className="font-semibold text-[#16132B]">Website:</dt>
              <dd>
                <a
                  href={website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-[#6039F5] hover:underline"
                >
                  {website}
                </a>
              </dd>
            </div>
          </dl>
        </div>
      </section>

      {/* Main Content + Table of Contents */}
      <div className="mx-auto max-w-[1160px] px-6 py-12 lg:grid lg:grid-cols-12 lg:gap-12 lg:py-16">
        {/* Desktop Sticky TOC */}
        <aside className="hidden lg:col-span-4 lg:block">
          <nav
            aria-label="Document sections"
            className="sticky top-24 rounded-2xl border border-[#E5E2F5] bg-[#F7F6FC]/60 p-5"
          >
            <p className="text-xs font-bold tracking-[0.08em] text-[#524E6E] uppercase">Contents</p>
            <ol className="mt-3 max-h-[calc(100vh-12rem)] space-y-1.5 overflow-y-auto pr-2 text-sm">
              {toc.map((item) => (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    className="block rounded-lg px-2.5 py-1.5 text-[#524E6E] transition-colors hover:bg-white hover:text-[#6039F5]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        </aside>

        {/* Mobile Section Jump Details */}
        <div className="mb-8 lg:hidden">
          <details className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]/70 p-4">
            <summary className="cursor-pointer text-sm font-semibold text-[#16132B]">
              Jump to section ({toc.length})
            </summary>
            <ol className="mt-3 grid grid-cols-1 gap-1.5 text-sm sm:grid-cols-2">
              {toc.map((item) => (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    className="block rounded-md px-2 py-1 text-[#524E6E] hover:bg-white hover:text-[#6039F5]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ol>
          </details>
        </div>

        {/* Document Prose */}
        <article className="lg:col-span-8">
          <div className="space-y-10 text-[15px] leading-[1.75] text-[#28234A]">{children}</div>

          {/* Companion Legal Link */}
          <div className="mt-14 flex flex-col gap-4 rounded-2xl border border-[#E5E2F5] bg-[#F7F6FC] p-6 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-semibold tracking-[0.08em] text-[#524E6E] uppercase">
                Related Document
              </p>
              <h2 className="mt-1 text-lg font-bold text-[#16132B]">{otherDoc.label}</h2>
              <p className="mt-1 text-sm text-[#524E6E]">{otherDoc.description}</p>
            </div>
            <Link
              to={otherDoc.to}
              className="inline-flex min-h-[42px] shrink-0 items-center justify-center rounded-xl bg-[#6039F5] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#4C26DC]"
            >
              Read {otherDoc.label}
            </Link>
          </div>
        </article>
      </div>
    </PublicLayout>
  );
}

export function LegalSection({
  id,
  heading,
  children,
}: {
  id: string;
  heading: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24 border-b border-[#E5E2F5]/80 pb-8 last:border-b-0">
      <h2 className="text-xl font-bold tracking-tight text-[#16132B] sm:text-2xl">{heading}</h2>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

export function LegalSubSection({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <div className="pt-2">
      <h3 className="text-base font-bold text-[#16132B] sm:text-lg">{heading}</h3>
      <div className="mt-2.5 space-y-3">{children}</div>
    </div>
  );
}
