import type { FocusEvent } from "react";

/**
 * For the `onFocus` of a region with something stuck over its foot: the browser leaves a focused control that is on
 * screen where it is, under the stuck layer or not, so a keyboard's focus is brought clear by asking, which counts the
 * control's scroll margin (give the controls a `scroll-mb-*` as tall as the layer). A press of the pointer moves nothing.
 */
export const bringClear = ({ target }: FocusEvent<HTMLElement>) => {
  if (target.matches(":focus-visible")) target.scrollIntoView({ block: "nearest" });
};
