# Testing Guide

This document outlines the testing strategy, conventions, and best practices for the FINOS Workspace project.

## Table of Contents

- [Testing Philosophy](#testing-philosophy)
- [Test Structure](#test-structure)
- [Running Tests](#running-tests)
- [Unit Testing](#unit-testing)
- [Integration Testing](#integration-testing)
- [E2E Testing](#e2e-testing)
- [Mocking with MSW](#mocking-with-msw)
- [TDD Workflow](#tdd-workflow)
- [Coverage Requirements](#coverage-requirements)
- [Common Patterns](#common-patterns)
- [Troubleshooting](#troubleshooting)

---

## Testing Philosophy

We follow a **Test-Driven Development (TDD)** approach for new features:

1. **Write the test first** - Define expected behavior before implementation
2. **Make it fail** - Verify the test fails for the right reason
3. **Make it pass** - Write minimal code to pass the test
4. **Refactor** - Clean up with the safety net of passing tests

### Testing Pyramid

```text
        /\
       /E2E\        <- Few, critical user journeys
      /------\
     /Integration\  <- API + component interactions
    /--------------\
   /   Unit Tests   \ <- Many, fast, isolated
  /------------------\
```

- **Unit tests**: Test individual functions, hooks, and components in isolation
- **Integration tests**: Test component interactions with mocked APIs (MSW)
- **E2E tests**: Test critical user flows in a real browser (Playwright)

---

## Test Structure

```text
tests/
├── unit/                    # Unit tests (Vitest)
│   ├── api/                 # API client function tests
│   ├── components/          # React component tests
│   │   ├── AI/
│   │   ├── AdminUsers/
│   │   ├── General/
│   │   └── ...
│   ├── hooks/               # Custom hook tests
│   ├── lib/utils/           # Utility function tests
│   └── routes/              # Route/page component tests
├── e2e/                     # End-to-end tests (Playwright)
│   ├── helpers.ts           # Shared E2E utilities (the account, signing in)
│   ├── global.setup.ts      # Signs in once and saves the session
│   └── *.spec.ts            # E2E test files
└── mocks/                   # MSW mock handlers
    ├── handlers.ts          # API request handlers
    ├── server.ts            # MSW server setup
    └── msw-utils.ts         # MSW test utilities
```

### File Naming Conventions

| Type | Pattern | Example |
|------|---------|---------|
| Unit test | `{ComponentName}.test.tsx` | `Avatar.test.tsx` |
| Hook test | `{hookName}.test.ts` | `useDrag.test.ts` |
| Utility test | `{utilName}.test.ts` | `app.test.ts` |
| E2E test | `{feature}.spec.ts` | `auth.spec.ts` |

### Test Location

Tests should mirror the source structure:

```text
src/components/General/Avatar.tsx
    └── tests/unit/components/General/Avatar.test.tsx

src/hooks/useDrag.tsx
    └── tests/unit/hooks/useDrag.test.tsx

src/api/auth.api.ts
    └── tests/unit/api/auth.api.test.ts
```

---

## Running Tests

### Unit Tests

```bash
# Run all unit tests
npm run test:unit

# Run in watch mode (development)
npx vitest tests/unit

# Run specific test file
npx vitest run tests/unit/components/General/Avatar.test.tsx

# Run tests matching pattern
npx vitest run -t "Avatar"

# Run with coverage report
npm run test:unit -- --coverage
```

### Integration Tests

```bash
npm run test:integration
```

### E2E Tests

The tests run against a running stack over HTTPS, as a deployment serves it, and sign in as an
account that exists there. The session cookie is Secure, and WebKit does not count
http://localhost as secure. Start the whole stack from the repository root with
`docker-compose.e2e.yml`, which puts a TLS front before the web app, the API and the agent with a
certificate from a certificate authority made for the purpose, and name the administrator it
created: the address in `backend-api/backend/scripts/cfgs/config.toml`, and the password you set
for it:

```bash
# from the repository root, once
frontend/tests/e2e/make-tls.sh frontend/tests/e2e/tls/certs localhost
docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --build
docker compose run --rm init python -m scripts.init_users --new-password <the administrator's email>
export E2E_USER_EMAIL=<the administrator's email>
export E2E_USER_PASSWORD=<their password>
# The browsers ignore the unknown authority (playwright.config.ts); the tests' own servers that
# call the API trust it through Node
export NODE_EXTRA_CA_CERTS="$PWD/frontend/tests/e2e/tls/certs/ca.pem"
# E2E_BASE_URL defaults to https://localhost:3000, E2E_API_URL to https://localhost:8000

# Run all E2E tests
npm run test:e2e

# Run with UI (interactive mode)
npx playwright test tests/e2e --ui

# Run specific test file
npx playwright test tests/e2e/auth.spec.ts

# Generate test code
npx playwright codegen tests/e2e
```

The stack's agent answers from a stub model. `copilot-live.spec.ts` checks the agent with a real
model and its web tools instead: it asks a question that needs `web_search` and `fetch_webpage`
and expects both to complete and the answer to cite a finos.org page. It is skipped unless
`E2E_LIVE_AGENT` is set. Give the stack a real model and a web search service: put
`NVIDIA_API_KEY`, `TINYFISH_API_KEY`, `WEB_SEARCH_PROVIDER=tinyfish` and
`WEB_FETCH_PROVIDER=tinyfish` in `agent/.env`, and start the agent with `E2E_DEFAULT_MODEL` set to
an NVIDIA model. CI does this when the repository's `NVIDIA_API_KEY` and `TINYFISH_API_KEY`
secrets are available to the run:

```bash
# from the repository root, with the stack above running and the keys in agent/.env
E2E_DEFAULT_MODEL=nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --no-deps --wait agent agent-mcp
cd frontend && E2E_LIVE_AGENT=1 npx playwright test tests/e2e/copilot-live.spec.ts --project=chromium
```

The `setup` project signs in once and keeps the session in `playwright/.auth/user.json`; the
other projects start from it. `.github/workflows/e2e.yml` runs the same tests in CI against a
stack of its own, over HTTPS, with an administrator whose password the run sets.

Every spec runs in the `chromium` project; the widget plugin specs (`plugin*.spec.ts`) also run
in `firefox` and `webkit`, since a plugin's frame, policy and workers are where the engines
differ (`npx playwright install chromium firefox webkit`), and so does
`dashboard-persistence.spec.ts`, since WebKit cancels a request made as the page goes away. The
plugin specs need the plugins directory the
API reads, named on this machine by `E2E_PLUGINS_DIR` (see `.github/workflows/e2e.yml` for the
compose override). `plugin-interop.spec.ts` runs public Anywidget modules fetched from PyPI at
pinned versions, so it runs only with `E2E_INTEROP=1`, and nightly in
`.github/workflows/plugin-interop.yml`.

### Storybook Accessibility Tests

Every story of the design system is also an accessibility test. Storybook's Vitest addon renders
each story in Chromium through Vitest's browser mode, and the accessibility addon checks it with axe
against WCAG 2 A and AA. A story fails when axe finds a violation. The check skips elements marked
`data-a11y-ignore`, disabled elements and elements with `aria-disabled="true"`, as
`.storybook/preview.ts` sets it, and a story can change that through its own `a11y` parameter.

```bash
# Once, for the browser the tests run in
npx playwright install chromium

npm run test-storybook
```

`.storybook/vitest.config.ts` runs the stories that `.storybook/main.ts` lists, with the app's Vite
configuration.

---

## Unit Testing

We use **Vitest** with **React Testing Library** for unit tests.

### Basic Component Test

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import MyComponent from "~/components/MyComponent";

describe("MyComponent", () => {
  it("renders correctly", () => {
    render(<MyComponent title="Hello" />);

    expect(screen.getByText("Hello")).toBeInTheDocument();
  });
});
```

### Testing User Interactions

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

describe("Button", () => {
  it("calls onClick when clicked", async () => {
    const user = userEvent.setup();
    const handleClick = vi.fn();

    render(<Button onClick={handleClick}>Click me</Button>);

    await user.click(screen.getByRole("button"));

    expect(handleClick).toHaveBeenCalledTimes(1);
  });
});
```

### Testing Hooks

```tsx
import { renderHook, act } from "@testing-library/react";
import { useCounter } from "~/hooks/useCounter";

describe("useCounter", () => {
  it("increments count", () => {
    const { result } = renderHook(() => useCounter());

    act(() => {
      result.current.increment();
    });

    expect(result.current.count).toBe(1);
  });
});
```

### Testing with React Query

```tsx
import { useQuery } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { Mock, vi } from "vitest";

vi.mock("@tanstack/react-query", () => ({
  useQuery: vi.fn(),
}));

describe("DataComponent", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("shows loading state", () => {
    (useQuery as Mock).mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });

    render(<DataComponent />);

    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("shows data when loaded", () => {
    (useQuery as Mock).mockReturnValue({
      data: { name: "Test" },
      isLoading: false,
      isError: false,
    });

    render(<DataComponent />);

    expect(screen.getByText("Test")).toBeInTheDocument();
  });
});
```

---

## Integration Testing

Integration tests verify components work correctly with mocked API responses.

### Using MSW for API Mocking

```tsx
import { render, screen, waitFor } from "@testing-library/react";
import { setupMSW, server, http, HttpResponse } from "@/tests/mocks/msw-utils";

describe("UserProfile", () => {
  setupMSW(); // Sets up MSW lifecycle (beforeAll, afterEach, afterAll)

  it("displays user data from API", async () => {
    // Override default handler for this test
    server.use(
      http.get("/api/user", () => {
        return HttpResponse.json({ name: "John Doe", email: "john@example.com" });
      })
    );

    render(<UserProfile />);

    await waitFor(() => {
      expect(screen.getByText("John Doe")).toBeInTheDocument();
    });
  });

  it("handles API errors", async () => {
    server.use(
      http.get("/api/user", () => {
        return HttpResponse.json({ error: "Not found" }, { status: 404 });
      })
    );

    render(<UserProfile />);

    await waitFor(() => {
      expect(screen.getByText("Error loading user")).toBeInTheDocument();
    });
  });
});
```

---

## E2E Testing

We use **Playwright** for end-to-end tests that simulate real user behavior.

### Basic E2E Test

```typescript
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("user can create a dashboard", async ({ page }) => {
  await login(page);

  // Wait for app to load
  await page.waitForSelector("#tabs", { timeout: 30000 });

  // Create new dashboard
  await page.click('[data-testid="new-dashboard-button"]');
  await page.fill('[data-testid="dashboard-name-input"]', "My Dashboard");
  await page.click('[data-testid="create-dashboard-submit"]');

  // Verify dashboard was created
  await expect(page.getByText("My Dashboard")).toBeVisible();
});
```

### E2E Helper Functions

Located in `tests/e2e/helpers.ts`:

- `login(page)` - Authenticate user
- `onboardUser(page)` - Complete onboarding flow
- `acceptTermsAndConditions(page)` - Accept TOS
- `dismissChangeLog(page)` - Dismiss changelog modal
- `handleFirstTime(page)` - Handle first-time user setup

### When to Write E2E Tests

Write E2E tests for:

- Critical user journeys (login, dashboard creation, data viewing)
- Flows that span multiple pages
- Features with complex browser interactions (drag-drop, charting)

Do NOT write E2E tests for:

- Individual component behavior (use unit tests)
- API response handling (use integration tests)
- Edge cases and error states (use unit/integration tests)

---

## Mocking with MSW

Mock Service Worker (MSW) intercepts network requests for realistic API mocking. Our MSW setup provides comprehensive handlers for all API endpoints.

### MSW File Structure

```text
tests/mocks/
├── handlers.ts      # API request handlers (organized by domain)
├── server.ts        # MSW server setup
└── msw-utils.ts     # Test utilities and setup helpers
```

### Available Mock Data

Located in `tests/mocks/handlers.ts`:

```typescript
import {
  mockUser,
  mockValidateResponse,
  mockDashboardData,
  mockUsage,
  mockAccess,
} from "~/tests/mocks/handlers";
```

| Mock Object | Description |
|-------------|-------------|
| `mockUser` | Default authenticated user object |
| `mockValidateResponse` | Token validation response |
| `mockDashboardData` | Dashboard sync response (owned/shared) |
| `mockUsage` | Usage limits and current usage |
| `mockAccess` | What the user's roles let them do (`GET /app/access`) |

### Handler Organization

The `handlers.ts` file is organized by API domain:

```typescript
// ============ Auth Endpoints ============
http.post(`${BASE_URL}/app/login`, ...)
http.get(`${BASE_URL}/app/validate`, ...)
http.post(`${BASE_URL}/app/logout`, ...)

// ============ Dashboard Endpoints ============
http.get(`${BASE_URL}/app/dash/sync`, ...)
http.post(`${BASE_URL}/app/dash/sync`, ...)

// ============ Usage & Access Endpoints ============
http.get(`${BASE_URL}/app/usage`, ...)
http.get(`${BASE_URL}/app/access`, ...)

// ============ Data Connector Endpoints ============
http.get(`${BASE_URL}/app/data-connectors/api-source`, ...)

// ============ Copilot Endpoints ============
http.post(`${BASE_URL}/app/copilot-chats`, ...)

// ============ Passthrough Handlers ============
http.all("https://test-backend.com/*", () => passthrough())
```

### Creating Custom Handlers

```typescript
import { http, HttpResponse } from "msw";

// Success handler
export const customHandler = http.get("/api/custom", () => {
  return HttpResponse.json({ data: "value" });
});

// Error handler
export const errorHandler = http.get("/api/custom", () => {
  return HttpResponse.json({ error: "Failed" }, { status: 500 });
});

// Use in tests
server.use(customHandler);
```

### Handler Patterns

**1. Conditional responses based on request body:**

```typescript
http.post(`${BASE_URL}/app/login`, async ({ request }) => {
  const body = await request.json();

  if (body.email === "invalid@example.com") {
    return HttpResponse.json({ detail: "Invalid credentials" }, { status: 401 });
  }

  if (body.email === "2fa@example.com") {
    return HttpResponse.json({ requires_2fa: true }, { status: 200 });
  }

  return HttpResponse.json({ ...mockUser, status: 200 });
});
```

**2. Conditional responses based on auth header:**

```typescript
http.get(`${BASE_URL}/app/validate`, ({ request }) => {
  const authHeader = request.headers.get("Authorization");

  if (!authHeader || authHeader === "Bearer invalid-token") {
    return HttpResponse.json({ detail: "Unauthorized" }, { status: 401 });
  }

  return HttpResponse.json(mockValidateResponse);
});
```

**3. Dynamic route parameters:**

```typescript
http.get(`${BASE_URL}/app/files/:fileUuid/presigned-url`, ({ params }) => {
  const { fileUuid } = params;
  return HttpResponse.json({
    pre_signed_url: `https://storage.example.com/${fileUuid}`,
    stored_file_uuid: fileUuid,
  });
});
```

**4. Passthrough for test-specific URLs:**

```typescript
// Allow vi.fn() mocked URLs to pass through MSW
http.all("https://test-backend.com/*", () => passthrough()),
http.all("http://localhost/*", () => passthrough()),
```

### Handler Utilities

```typescript
import { createMockHandler, createErrorHandler } from "~/tests/mocks/handlers";

// Quick success response
const handler = createMockHandler("get", "/app/data", { items: [] });

// Quick error response
const errorHandler = createErrorHandler("get", "/app/data", "Server error", 500);
```

### Overriding Handlers in Tests

```typescript
import { server, http, HttpResponse } from "~/tests/mocks/msw-utils";

describe("MyComponent", () => {
  setupMSW();

  it("handles API error", async () => {
    // Override default handler for this test only
    server.use(
      http.get(`${BASE_URL}/app/usage`, () => {
        return HttpResponse.json({ detail: "Rate limited" }, { status: 429 });
      })
    );

    render(<MyComponent />);
    // Test error handling...
  });
});
```

### Adding New Handlers

When adding new API endpoints:

1. Add the handler to the appropriate section in `handlers.ts`
2. Follow the existing naming pattern: `http.{method}(\`${BASE_URL}/app/{endpoint}\`, ...)`
3. Include error scenarios for common cases (401, 404, 500)
4. Add mock data constants if needed for reuse
5. Document any special behavior in comments

---

## TDD Workflow

### For New Features

1. **Write E2E test** (if user-facing feature):

   ```typescript
   test("user can export dashboard to PDF", async ({ page }) => {
     // This will fail - feature doesn't exist
     await page.click('[data-testid="export-pdf-button"]');
     await expect(page.getByText("PDF exported")).toBeVisible();
   });
   ```

2. **Write integration test** for component:

   ```typescript
   describe("ExportButton", () => {
     setupMSW();

     it("calls export API when clicked", async () => {
       // This will fail - component doesn't exist
       render(<ExportButton dashboardId="123" />);
       await userEvent.click(screen.getByRole("button"));
       // Assert API was called
     });
   });
   ```

3. **Write unit tests** for utilities/hooks:

   ```typescript
   describe("useExport", () => {
     it("returns export function", () => {
       // This will fail - hook doesn't exist
       const { result } = renderHook(() => useExport());
       expect(result.current.exportToPDF).toBeDefined();
     });
   });
   ```

4. **Implement** code to make tests pass

5. **Refactor** with confidence

### For Bug Fixes

1. **Write a test that reproduces the bug**
2. **Verify the test fails**
3. **Fix the bug**
4. **Verify the test passes**
5. **Commit both the test and fix together**

---

## Coverage Requirements

### Current Thresholds

```typescript
// vite.config.ts
coverage: {
  thresholds: {
    lines: 20,
    functions: 20,
    branches: 15,
    statements: 20,
  }
}
```

### Target Coverage by Area

| Area | Current | Target |
|------|---------|--------|
| API modules | 88% | 90%+ |
| Hooks | 55% | 80%+ |
| Utils/Lib | 49% | 80%+ |
| Components | 8% | 60%+ |
| Routes | ~2% | 50%+ |

### New Code Requirements

- **All new code must have tests**
- **Minimum 80% coverage for new files**
- **Critical paths require 100% coverage** (auth, payments, data handling)

---

## Common Patterns

### Testing Components with Providers

```tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return ({ children }) => (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        {children}
      </BrowserRouter>
    </QueryClientProvider>
  );
};

// Usage
render(<MyComponent />, { wrapper: createWrapper() });
```

### Testing Async Components

```tsx
import { waitFor, screen } from "@testing-library/react";

it("loads and displays data", async () => {
  render(<AsyncComponent />);

  // Wait for loading to finish
  await waitFor(() => {
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
  });

  // Assert on loaded content
  expect(screen.getByText("Data loaded")).toBeInTheDocument();
});
```

### Testing Error Boundaries

```tsx
it("displays error fallback on error", () => {
  const ThrowError = () => {
    throw new Error("Test error");
  };

  render(
    <ErrorBoundary fallback={<div>Something went wrong</div>}>
      <ThrowError />
    </ErrorBoundary>
  );

  expect(screen.getByText("Something went wrong")).toBeInTheDocument();
});
```

### Testing Portal Components

Portal components (modals, tooltips, dropdowns) render outside the React tree. Test them in isolation:

```tsx
describe("Modal", () => {
  it("renders content in portal", () => {
    render(<Modal isOpen={true}>Modal content</Modal>);

    // Content is in document but not in container
    expect(screen.getByText("Modal content")).toBeInTheDocument();
  });
});
```

---

## Troubleshooting

### Common Issues

**"Cannot find module" errors.**

- Ensure path aliases are configured in `vitest.setup.ts`
- Check that the import path matches the alias in `vite.config.ts`

**"ResizeObserver is not defined".**

- Already polyfilled in `vitest.setup.ts`
- If still failing, check test is using the setup file

**"Canvas is not defined".**

- Already mocked via `vitest-canvas-mock`
- For charting tests, may need additional mocking

**MSW not intercepting requests.**

- Ensure `setupMSW()` is called inside `describe` block
- Check request URL matches handler exactly
- Verify handler is using correct HTTP method

**Flaky async tests.**

- Use `waitFor` instead of arbitrary timeouts
- Ensure proper cleanup between tests
- Check for race conditions in state updates

### Debugging Tips

```tsx
// Print current DOM
screen.debug();

// Print specific element
screen.debug(screen.getByRole("button"));

// Log what queries are available
screen.logTestingPlaygroundURL();
```

### Getting Help

1. Check existing tests for similar patterns
2. Review React Testing Library docs: <https://testing-library.com/docs/react-testing-library/intro>
3. Check Vitest docs: <https://vitest.dev/>
4. Ask in team Slack channel
