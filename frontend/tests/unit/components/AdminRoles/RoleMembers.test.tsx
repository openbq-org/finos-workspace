import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import RoleMembers from "~/components/AdminRoles/RoleMembers";

vi.mock("~/components/Icon", () => ({
  default: ({ id }: { id: string }) => <span data-testid={`icon-${id}`} />,
}));

const users = [
  { name: "Alice Admin", email: "alice@example.com" },
  { name: "Alex Apple", email: "alex@example.com" },
  { name: "Bob Builder", email: "bob@example.com" },
];

function Harness(props: {
  initial: string[];
  onChange?: (value: string[]) => void;
  isLoading?: boolean;
  entityUsers?: typeof users;
}) {
  const [value, setValue] = useState(props.initial);
  return (
    <RoleMembers
      value={value}
      onChange={(next) => {
        props.onChange?.(next);
        setValue(next);
      }}
      entityUsers={props.entityUsers ?? users}
      isLoading={props.isLoading}
    />
  );
}

function group(title: RegExp) {
  const heading = screen.getByRole("heading", { name: title });
  return within(heading.closest("section") as HTMLElement);
}

function search(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Search people" }), {
    target: { value: text },
  });
}

describe("RoleMembers", () => {
  it("has one search field and no dropdown", () => {
    render(<Harness initial={["bob@example.com"]} />);

    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.queryByText("Add members")).not.toBeInTheDocument();
  });

  it("lists members and the other users in separate groups", () => {
    render(<Harness initial={["bob@example.com"]} />);

    const members = group(/^Members \(1\)$/);
    expect(members.getByText("Bob Builder")).toBeInTheDocument();
    expect(members.queryByText("Alice Admin")).not.toBeInTheDocument();
    const others = group(/^Not in this role \(2\)$/);
    expect(others.getByText("Alice Admin")).toBeInTheDocument();
    expect(others.getByText("Alex Apple")).toBeInTheDocument();
    expect(others.queryByText("Bob Builder")).not.toBeInTheDocument();
  });

  it("moves a user into the members when added and back when removed", () => {
    const onChange = vi.fn();
    render(<Harness initial={["bob@example.com"]} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Add Alice Admin" }));

    expect(onChange).toHaveBeenLastCalledWith(["bob@example.com", "alice@example.com"]);
    expect(group(/^Members \(2\)$/).getByText("Alice Admin")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Alice Admin from role" }),
    );

    expect(onChange).toHaveBeenLastCalledWith(["bob@example.com"]);
    expect(
      group(/^Not in this role \(2\)$/).getByText("Alice Admin"),
    ).toBeInTheDocument();
  });

  it("filters both groups with the one search, by name or email", () => {
    render(<Harness initial={["alice@example.com", "bob@example.com"]} />);

    search("al");

    expect(group(/^Members/).getByText("Alice Admin")).toBeInTheDocument();
    expect(group(/^Members/).queryByText("Bob Builder")).not.toBeInTheDocument();
    expect(group(/^Not in this role/).getByText("Alex Apple")).toBeInTheDocument();

    search("bob@");

    expect(group(/^Members/).getByText("Bob Builder")).toBeInTheDocument();
    expect(group(/^Not in this role/).getByRole("status")).toHaveTextContent(
      'No other users match "bob@"',
    );
  });

  it("adds every user the search shows with Add all", () => {
    const onChange = vi.fn();
    render(<Harness initial={["bob@example.com"]} onChange={onChange} />);

    search("alice");
    fireEvent.click(screen.getByRole("button", { name: "Add all" }));

    expect(onChange).toHaveBeenCalledWith(["bob@example.com", "alice@example.com"]);
  });

  it("says when every user is already a member", () => {
    render(
      <Harness
        initial={["alice@example.com", "alex@example.com", "bob@example.com"]}
      />,
    );

    expect(group(/^Not in this role \(0\)$/).getByRole("status")).toHaveTextContent(
      "Every user in the organization is a member",
    );
    expect(screen.getByRole("button", { name: "Add all" })).toBeDisabled();
  });

  it("says when the role has no members and when the users are loading", () => {
    render(<Harness initial={[]} isLoading entityUsers={[]} />);

    expect(group(/^Members \(0\)$/).getByRole("status")).toHaveTextContent(
      "No members yet",
    );
    expect(group(/^Not in this role/).getByRole("status")).toHaveTextContent(
      "Loading users…",
    );
  });
});
