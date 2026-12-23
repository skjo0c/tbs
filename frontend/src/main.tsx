import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, Outlet, RouterProvider } from "react-router";
import { CheckoutPage } from "./checkout-page.tsx";
import { ConcertListPage } from "./concert-list-page.tsx";
import { ConcertPage } from "./concert-page.tsx";
import { DemoUserProvider, DemoUserSwitcher } from "./demo-user.tsx";
import { MyBookingsPage } from "./my-bookings-page.tsx";
import "./styles.css";

const queryClient = new QueryClient();
const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: <ConcertListPage /> },
      { path: "/concerts/:id", element: <ConcertPage /> },
      { path: "/reservations/:id", element: <CheckoutPage /> },
      { path: "/me/reservations", element: <MyBookingsPage /> },
    ],
  },
]);

function Layout() {
  return (
    <>
      <header>
        <Link to="/me/reservations">My bookings</Link>
        <DemoUserSwitcher />
      </header>
      <Outlet />
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <DemoUserProvider>
        <RouterProvider router={router} />
      </DemoUserProvider>
    </QueryClientProvider>
  </StrictMode>,
);
