import { createFileRoute } from "@tanstack/react-router";
import { handlePreflight, handleTryOn } from "@/lib/try-on.server";

export const Route = createFileRoute("/api/try-on")({
  server: {
    handlers: {
      OPTIONS: ({ request }) => handlePreflight(request),
      POST: ({ request }) => handleTryOn(request),
    },
  },
});
