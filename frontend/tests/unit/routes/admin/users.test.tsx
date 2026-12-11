import * as TabsPrimitive from "@radix-ui/react-tabs";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "~/types/user.type";

const makeUser = (over: Partial<User>): User => ({
  uuid: "u",
  first_name: "",
  last_name: "",
  email: "",
  role: "",
  status: "active",
  last_login: null,
  last_active: null,
  permissions_uuid: "p",
  source: "user" as User["source"],
  ...over,
});

const USERS: User[] = [
  makeUser({
    uuid: "u1",
    first_name: "Alice",
    last_name: "Anderson",
    email: "alice@example.com",
    last_active: "2026-02-01T10:00:00Z",
  }),
  makeUser({
    uuid: "u2",
    first_name: "Bob",
    last_name: "Brown",
    email: "bob@example.com",
    status: "pending",
  }),
  makeUser({
    uuid: "u3",
    first_name: "Carol",
    last_name: "Clark",
    email: "carol@example.com",
    permissions_uuid: "admin-map",
  }),
  makeUser({
    uuid: "u4",
    first_name: "Dan",
    last_name: "Diaz",
    email: "dan@example.com",
    is_superuser: true,
  }),
];

const access = vi.hoisted(() => ({ isSuperuser: false }));

vi.mock("~/hooks/useEntityAdmin", () => ({
  useIsEntityAdmin: () => ({ isEntityAdmin: access.isSuperuser, isLoading: false }),
}));

vi.mock("~/components/AdminRoles/adminUseQueries", () => ({
  useUsers: () => ({ data: USERS, isLoading: false, isError: false, error: null }),
  useEntityMap: () => ({ data: [] }),
  useEntityRoles: () => ({ data: [] }),
  buildEntityNameMap: () => new Map([["admin-map", "Admin"]]),
  buildUserRolesMap: () => new Map(),
}));

vi.mock("~/components/LayoutAuth/Skeleton/SettingsLayout", () => ({
  SettingsLayout: ({ children }: { children: ReactNode }) => (
    <TabsPrimitive.Root value="users">{children}</TabsPrimitive.Root>
  ),
}));

vi.mock("~/components/AdminUsers/AdminUserDetailsDialog", () => ({
  default: ({ user, readOnly }: { user: User; readOnly?: boolean }) => (
    <div data-testid="user-details-dialog" data-read-only={String(!!readOnly)}>
      {user.email}
    </div>
  ),
}));

vi.mock("~/components/AdminUsers/AdminInviteUsersDialog", () => ({
  AdminInviteUsersDialog: () => null,
}));

vi.mock("~/components/AdminUsers/ExportUsersDialog", () => ({ default: () => null }));

import AdminUsers from "~/routes/admin/users";

let originalRO: typeof ResizeObserver;

beforeEach(() => {
  access.isSuperuser = false;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 1000,
    height: 500,
    top: 0,
    left: 0,
    right: 1000,
    bottom: 500,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
  originalRO = global.ResizeObserver;
  global.ResizeObserver = class {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      this.cb(
        [
          {
            target: el,
            contentRect: { width: 1000, height: 500 } as DOMRectReadOnly,
            borderBoxSize: [{ inlineSize: 1000, blockSize: 500 }],
          } as unknown as ResizeObserverEntry,
        ],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  global.ResizeObserver = originalRO;
  vi.restoreAllMocks();
});

const renderPage = () =>
  render(
    <MemoryRouter>
      <AdminUsers />
    </MemoryRouter>,
  );

describe("AdminUsers", () => {
  it("renders user names as plain text, not clickable links", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("Alice Anderson")).toBeInTheDocument());
    expect(
      screen.queryByRole("button", { name: "Alice Anderson" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Alice Anderson" }),
    ).not.toBeInTheDocument();
  });

  it("lets an admin edit users and developers, and only view admins and superusers", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("Alice Anderson")).toBeInTheDocument());

    const editButtons = screen.getAllByRole("button", { name: "Edit user" });
    const viewButtons = screen.getAllByRole("button", { name: "View user" });
    expect(editButtons).toHaveLength(2);
    expect(viewButtons).toHaveLength(2);

    fireEvent.click(editButtons[0]);
    expect(screen.getByTestId("user-details-dialog")).toHaveAttribute(
      "data-read-only",
      "false",
    );
  });

  it("opens an admin read-only for a plain admin", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("Carol Clark")).toBeInTheDocument());

    fireEvent.click(screen.getAllByRole("button", { name: "View user" })[0]);
    expect(screen.getByTestId("user-details-dialog")).toHaveAttribute(
      "data-read-only",
      "true",
    );
  });

  it("lets a superuser edit everyone", async () => {
    access.isSuperuser = true;
    renderPage();
    await waitFor(() => expect(screen.getByText("Dan Diaz")).toBeInTheDocument());

    expect(screen.getAllByRole("button", { name: "Edit user" })).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "View user" })).not.toBeInTheDocument();
  });

  it("filters rows via the debounced search", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("Bob Brown")).toBeInTheDocument());

    fireEvent.change(screen.getByPlaceholderText(/Search/), {
      target: { value: "Alice" },
    });

    await waitFor(
      () => expect(screen.queryByText("Bob Brown")).not.toBeInTheDocument(),
      { timeout: 1500 },
    );
    expect(screen.getByText("Alice Anderson")).toBeInTheDocument();
  });
});
