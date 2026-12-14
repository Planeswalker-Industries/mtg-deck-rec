"use client";

import { Box, ButtonBase, ListSubheader, useMediaQuery, type Theme } from "@mui/material";
import { Suspense, type ReactNode } from "react";
import {
  AppBar,
  Inspector,
  Loading,
  Menu,
  MenuItemLink,
  Sidebar,
  SkipNavigationButton,
  TitlePortal,
  useSidebarState,
  type LayoutProps,
} from "react-admin";
import {
  BookOpen,
  ChevronDown,
  CircleAlert,
  Gem,
  HeartPulse,
  House,
  ListTodo,
  Inbox,
  Layers,
  Library,
  Percent,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Tags,
  Users,
  type LucideIcon,
} from "lucide-react";
import { MenuIcon } from "./menu-icon";
import { useOpenCounts } from "./open-counts";
import { useTicketBoard } from "./tickets-view";

/**
 * React Admin's own <Layout>, rebuilt so the admin area sits inside the site rather than on top of it.
 *
 * Four things it gives no props for:
 *
 *  - It wraps its content in a <main>, and this app renders inside the site layout's <main>. Two main landmarks on
 *    one page is invalid and leaves anything asking for "the main region" with an ambiguous answer. The element is a
 *    <div> here; it keeps RaLayout's class names, so the theme's styles still apply.
 *  - Its app bar is fixed to the top of the viewport, where it covers the site header. It is `static` here and
 *    scrolls with the page, which also removes the top margin <Layout> adds to clear it.
 *  - It is 100vh tall, which on top of the site's header and footer makes a page taller than the screen with nothing
 *    in the extra space. The frame is sized to what is left instead.
 *  - Its app bar carries a user menu, which is the site header's account control a second time, twenty pixels lower.
 *    `userMenu={false}` drops it; the refresh button and the sidebar toggle stay, because nothing else offers those.
 *  - Its root is `min-width: fit-content`, which makes the whole *page* as wide as the widest table. The site clips
 *    horizontal overflow on <html> and <body> (a full-bleed hero needs it), so on a phone that put the far columns
 *    somewhere no scroll could reach and cut the site header off mid-word. The frame stays within the viewport here
 *    and the table scrolls inside its own card instead.
 */

/**
 * The menu, in groups by what an admin comes to do: the inboxes first (they are what needs a person), then people,
 * then what shapes recommendations, then the data pipeline. Every screen is a route of the one admin app, so moving
 * between them keeps the menu, the cache and the scroll of the frame.
 */
function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  const [open] = useSidebarState();
  return (
    <>
      {/* A collapsed menu is icons only: the group names would be cut to a letter, so they leave with the labels. */}
      {open && (
        <ListSubheader
          disableSticky
          sx={{
            backgroundColor: "transparent",
            color: "var(--wood-muted)",
            fontSize: "0.75rem",
            fontWeight: 700,
            letterSpacing: "0.06em",
            lineHeight: 1,
            textTransform: "uppercase",
            pt: 2,
            pb: 0.75,
            px: 2.5,
          }}
        >
          {label}
        </ListSubheader>
      )}
      {children}
    </>
  );
}

/** A count beside an inbox's name, in the bar's ink; nothing at all when the inbox is empty. */
function CountBadge({ count, label }: { count: number | undefined; label: string }) {
  if (!count) return null;
  return (
    <Box
      component="span"
      aria-label={`${count} ${label}`}
      sx={{
        ml: "auto",
        pl: 1,
        fontFamily: "var(--font-mono)",
        fontSize: "0.8125rem",
        color: "var(--wood-ink)",
      }}
    >
      {count.toLocaleString()}
    </Box>
  );
}

function Item({ to, label, icon, badge }: { to: string; label: string; icon: LucideIcon; badge?: ReactNode }) {
  return (
    <MenuItemLink
      to={to}
      primaryText={
        <Box component="span" sx={{ display: "flex", alignItems: "center", width: "100%" }}>
          {label}
          {badge}
        </Box>
      }
      leftIcon={<MenuIcon icon={icon} />}
    />
  );
}

function AdminMenu() {
  const counts = useOpenCounts();
  const tickets = useTicketBoard();
  return (
    <Menu>
      <Menu.DashboardItem primaryText="Home" leftIcon={<MenuIcon icon={House} />} />
      <MenuGroup label="Inbox">
        <Item to="/reports" label="Feedback reports" icon={Inbox} badge={<CountBadge count={counts.data?.reports} label="open" />} />
        <Item to="/errors" label="Error tickets" icon={CircleAlert} badge={<CountBadge count={counts.data?.errors} label="open" />} />
      </MenuGroup>
      <MenuGroup label="Project">
        <Item to="/tickets" label="Tickets" icon={ListTodo} badge={<CountBadge count={tickets.data?.openCount} label="open" />} />
      </MenuGroup>
      <MenuGroup label="People">
        <Item to="/users" label="Users" icon={Users} />
        <Item to="/platform-admins" label="Platform admins" icon={ShieldCheck} />
        <Item to="/public-decks" label="Public decks" icon={Library} />
        <Item to="/audit-log" label="Audit log" icon={ScrollText} />
      </MenuGroup>
      <MenuGroup label="Recommendations">
        <Item to="/tags" label="Tags" icon={Tags} />
        <Item to="/accept-rates" label="Accept rate" icon={Percent} />
        <Item to="/game-changers" label="Game Changers" icon={Gem} />
        <Item to="/how-build-works" label="How Build works" icon={BookOpen} />
      </MenuGroup>
      <MenuGroup label="Data">
        <Item to="/sync-runs" label="Sync runs" icon={RefreshCw} />
        <Item to="/crawls" label="Deck crawls" icon={Layers} />
        <Item to="/health" label="Health" icon={HeartPulse} />
        <Item to="/settings" label="Settings" icon={SlidersHorizontal} />
      </MenuGroup>
    </Menu>
  );
}

/** Off screen but read out: what the phone title button opens. */
const VISUALLY_HIDDEN = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
} as const;
/** A phone's minimum touch target. */
const TOUCH_TARGET_PX = 44;
const CHEVRON_PX = 20;

/**
 * The screen's title, which on a phone is also the button that opens the admin menu. The site header already has a
 * ≡ for the site's menu there, so a second ≡ a bar lower read as the same control; the screen's name with a chevron
 * says which menu this is. Past a phone the menu is docked and the ≡ beside the title folds it to icons.
 */
function AdminTitle() {
  const phone = useMediaQuery<Theme>((theme) => theme.breakpoints.down("sm"));
  const [open, setOpen] = useSidebarState();
  if (!phone) return <TitlePortal variant="h6" />;
  return (
    <ButtonBase
      onClick={() => setOpen(!open)}
      aria-expanded={open}
      sx={{
        flex: 1,
        minWidth: 0,
        minHeight: TOUCH_TARGET_PX,
        justifyContent: "flex-start",
        gap: 0.5,
        px: 1,
        borderRadius: 1,
        color: "var(--wood-link)",
        "&.Mui-focusVisible": { outline: "2px solid var(--wood-link)", outlineOffset: 2 },
      }}
    >
      {/* The title stays text the page writes into; the button's name is that title and the hidden words after it. */}
      <TitlePortal variant="h6" component="span" sx={{ flex: "0 1 auto" }} />
      <ChevronDown aria-hidden size={CHEVRON_PX} style={{ flexShrink: 0, transform: open ? "rotate(180deg)" : undefined }} />
      <Box component="span" sx={VISUALLY_HIDDEN}>
        , admin menu
      </Box>
    </ButtonBase>
  );
}

/** The title and the reload control, and nothing that the site header already provides. */
const AdminAppBar = () => {
  // The menu's inbox counts, read here because the bar is always mounted. On a phone the menu itself mounts only when
  // it opens, so reading them there left the counts missing for the first seconds of every open.
  useOpenCounts();
  return (
    <AppBar
      position="static"
      color="transparent"
      userMenu={false}
      // On a phone the title is the menu's button, so React Admin's own ≡ goes.
      sx={{ "& .RaAppBar-menuButton": { display: { xs: "none", sm: "inline-flex" } } }}
    >
      <AdminTitle />
    </AppBar>
  );
};

export const AdminLayout = ({ children }: LayoutProps) => (
  <Box
    className="layout RaLayout-root"
    sx={{
      display: "flex",
      flexDirection: "column",
      position: "relative",
      zIndex: 1,
      width: "100%",
      minWidth: 0,
      minHeight: "70vh",
      // The walnut shows around the bar and the sheet, as on every other page.
      backgroundColor: "transparent",
    }}
  >
    <SkipNavigationButton />
    <Box className="RaLayout-appFrame" sx={{ display: "flex", flexDirection: "column", flexGrow: 1 }}>
      <AdminAppBar />
      <Box className="RaLayout-contentWithSidebar" sx={{ display: "flex", flexGrow: 1, minWidth: 0, transition: "none" }}>
        <Sidebar>
          <AdminMenu />
        </Sidebar>
        <Box
          id="main-content"
          className="RaLayout-content"
          sx={{
            display: "flex",
            flexDirection: "column",
            flexGrow: 1,
            minWidth: 0,
            // The sheet runs edge to edge on a phone, like every page's sheets; past that it sits in the wood's gutter.
            px: { xs: 0, sm: 3 },
            py: 3,
          }}
        >
          {/* The screen is one paper sheet: lists, records and forms lie flat on it, ruled off with seams. */}
          <Box className="sheet" sx={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, p: { xs: 2, sm: 3 } }}>
            <Suspense fallback={<Loading />}>{children}</Suspense>
          </Box>
        </Box>
      </Box>
    </Box>
    <Inspector />
  </Box>
);
