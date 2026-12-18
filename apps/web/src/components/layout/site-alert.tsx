import { getSiteAlert } from "@/lib/server/site-alert";
import { SiteAlertBar } from "./site-alert-bar";

/** The site alert under the header, when an admin has set one; nothing otherwise. Read once per page load (cached). */
export async function SiteAlert() {
  const alert = await getSiteAlert();
  return alert ? <SiteAlertBar alert={alert} inColumn /> : null;
}
