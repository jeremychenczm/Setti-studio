import { Fragment, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router";
import { router } from "./app/router";
import { DevicePreview } from "./dev/DevicePreview";
import "./index.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

// The web / iPad preview switch exists in development only.
const Preview = import.meta.env.DEV ? DevicePreview : Fragment;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Preview>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </Preview>
  </StrictMode>,
);
