import type { MetadataRoute } from "next";
import { getTranslations } from "next-intl/server";
import { THEME_COLOR } from "@/ui/install";

/**
 * The web app manifest (`/manifest.webmanifest`): what Android installs and what an iPhone's
 * "Add to Home Screen" reads with the apple-touch-icon and the apple-mobile-web-app tags of the
 * root layout. Opens full screen (standalone) on the rep's home. The name is the default
 * language's (Arabic): a manifest is one per deployment, not per user.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const t = await getTranslations({ locale: "ar", namespace: "app" });
  return {
    id: "/app",
    name: t("name"),
    short_name: t("name"),
    lang: "ar",
    dir: "rtl",
    start_url: "/app",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#FFFFFF",
    theme_color: THEME_COLOR,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
