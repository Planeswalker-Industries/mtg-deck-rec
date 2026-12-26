import { Gauge, Inbox, Sparkles, Users, Workflow, Wrench, type LucideIcon } from "lucide-react";

/** The counts a screen can wear in the navigation. */
export type AreaCount = "errors" | "reports" | "tickets";

export interface Screen {
  to: string;
  label: string;
  count?: AreaCount;
  /** Other words someone would jump to it by. */
  words?: string;
}

export interface Area {
  label: string;
  icon: LucideIcon;
  screens: readonly Screen[];
}

/**
 * The console's six areas, by what an admin comes to do: see that all is well, answer what came in, keep the pipeline
 * running, look after players, tune what is suggested, and run the project. An area's first screen is where it opens.
 */
export const AREAS: readonly Area[] = [
  { label: "Overview", icon: Gauge, screens: [{ to: "/", label: "Overview", words: "home dashboard" }] },
  {
    label: "Inbox",
    icon: Inbox,
    screens: [
      { to: "/errors", label: "Error tickets", count: "errors", words: "bugs failures" },
      { to: "/reports", label: "Feedback", count: "reports", words: "reports replies" },
    ],
  },
  {
    label: "Pipeline",
    icon: Workflow,
    screens: [
      { to: "/sync-runs", label: "Jobs", words: "worker sync runs schedule" },
      { to: "/crawls", label: "Deck sources", words: "crawls archidekt topdeck" },
      { to: "/health", label: "Search and speed", words: "health index latency cache" },
    ],
  },
  {
    label: "Players",
    icon: Users,
    screens: [
      { to: "/users", label: "Accounts", words: "users admins banned collections" },
      { to: "/decks", label: "Decks", words: "public private saved" },
      { to: "/audit-log", label: "Audit log", words: "history" },
    ],
  },
  {
    label: "Recommendations",
    icon: Sparkles,
    screens: [
      { to: "/accept-rates", label: "Accept rate", words: "suggestions taken" },
      { to: "/tags", label: "Tags", words: "tagger switch off" },
      { to: "/game-changers", label: "Game Changers", words: "brackets" },
      { to: "/how-build-works", label: "How Build works", words: "explainer" },
    ],
  },
  {
    label: "Studio",
    icon: Wrench,
    screens: [
      { to: "/settings", label: "Settings", words: "config weights limits schedule" },
      { to: "/tickets", label: "Tickets", count: "tickets", words: "tasks project" },
    ],
  },
];

const under = (path: string, to: string) => (to === "/" ? path === "/" : path === to || path.startsWith(`${to}/`));

export const areaOf = (path: string): Area | undefined => AREAS.find((area) => area.screens.some((s) => under(path, s.to)));
export const screenOf = (path: string): Screen | undefined => AREAS.flatMap((a) => a.screens).find((s) => under(path, s.to));
