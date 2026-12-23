import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { ConcertListPage } from "./concert-list-page.tsx";
import { ConcertPage } from "./concert-page.tsx";
import "./styles.css";

const queryClient = new QueryClient();
const router = createBrowserRouter([
  { path: "/", element: <ConcertListPage /> },
  { path: "/concerts/:id", element: <ConcertPage /> },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
