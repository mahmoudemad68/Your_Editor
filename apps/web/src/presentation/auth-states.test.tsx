import "./dom-setup";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AuthScreen, RecoveryScreen } from "./auth-screen";
import { messagesFor } from "./i18n";
import { preferenceStore } from "./preferences";
import { SessionClient } from "./session-client";

const PROJECT_PATH = "/projects/018f6b6e-7c3a-7b2a-8d3e-9c0b1a2d3e4f";

function visit(search: string) {
  window.history.replaceState(null, "", `/sign-in${search}`);
}

afterEach(() => {
  cleanup();
  visit("");
  act(() => preferenceStore.setLanguage("en"));
  window.localStorage.clear();
});

function fill(email: string, password: string) {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
}

test("an existing account offers sign-in that keeps the safe return target", async () => {
  visit(`?returnTo=${encodeURIComponent(PROJECT_PATH)}`);
  const visited: string[] = [];
  const client = new SessionClient(async () =>
    Response.json({ message: "server detail" }, { status: 409 }),
  );
  render(<AuthScreen mode="register" client={client} navigate={(path) => visited.push(path)} />);
  fill("owner@example.test", "correct-horse-battery");
  fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
  await waitFor(() =>
    assert.equal(
      screen.getByRole("alert").textContent,
      "An account with that email already exists. Sign in instead.",
    ),
  );
  const instead = screen.getByRole("link", { name: "Sign in instead" });
  const expected = `/sign-in?returnTo=${encodeURIComponent(PROJECT_PATH)}`;
  assert.equal(instead.getAttribute("href"), expected);
  fireEvent.click(instead);
  assert.deepEqual(visited, [expected]);
  // Registering never shows the expired-session notice.
  assert.equal(screen.queryByText("Sign in to continue"), null);
});

test("a protected page's safe return target shows the session-expired notice", async () => {
  visit(`?returnTo=${encodeURIComponent(PROJECT_PATH)}`);
  const visited: string[] = [];
  const client = new SessionClient(async () =>
    Response.json({ id: "u1", email: "owner@example.test" }),
  );
  render(<AuthScreen mode="login" client={client} navigate={(path) => visited.push(path)} />);
  await screen.findByText("Sign in to continue");
  fill("owner@example.test", "correct-horse-battery");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  // The redirect after sign-in is unchanged: the existing safeReturnTo target.
  await waitFor(() => assert.deepEqual(visited, [PROJECT_PATH]));
});

for (const unsafe of ["//evil.example/path", "https://evil.example/", "/not-a-route"]) {
  test(`an unsafe return target (${unsafe}) shows no notice and returns home`, async () => {
    visit(`?returnTo=${encodeURIComponent(unsafe)}`);
    const visited: string[] = [];
    const client = new SessionClient(async () =>
      Response.json({ id: "u1", email: "owner@example.test" }),
    );
    render(<AuthScreen mode="login" client={client} navigate={(path) => visited.push(path)} />);
    fill("owner@example.test", "correct-horse-battery");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => assert.deepEqual(visited, ["/"]));
    assert.equal(screen.queryByText("Sign in to continue"), null);
  });
}

// QA-UIB4-1: "Your session ended" needs evidence of a session. `/` is also where a first-time
// visitor of the dashboard is sent, so it is not evidence; neither is switching between forms.
for (const search of [
  "",
  "?returnTo=%2F",
  "?returnTo=%2F%3Fview%3Drecent",
  "?returnTo=%2F%2Fevil.test",
]) {
  test(`sign-in with "${search}" shows no session-ended notice and links without a return target`, () => {
    visit(search);
    const visited: string[] = [];
    render(<AuthScreen mode="login" navigate={(path) => visited.push(path)} />);
    assert.equal(screen.queryByText("Sign in to continue"), null);
    assert.equal(screen.queryByText(/Your session ended/), null);
    fireEvent.click(screen.getByRole("link", { name: "New to EditAgent? Sign up" }));
    assert.deepEqual(visited, ["/sign-up"]);
  });
}

test("sign-up → Sign in on a fresh visit lands on sign-in without the notice", () => {
  visit("");
  const visited: string[] = [];
  render(<AuthScreen mode="register" navigate={(path) => visited.push(path)} />);
  fireEvent.click(screen.getByRole("link", { name: "Already have an account? Sign in" }));
  assert.deepEqual(visited, ["/sign-in"]);
  cleanup();
  window.history.replaceState(null, "", visited[0]);
  render(<AuthScreen mode="login" navigate={() => {}} />);
  assert.equal(screen.queryByText("Sign in to continue"), null);
});

test("a 409 without a return target offers plain Sign in instead (no notice after it)", async () => {
  visit("");
  const visited: string[] = [];
  const client = new SessionClient(async () =>
    Response.json({ message: "server detail" }, { status: 409 }),
  );
  render(<AuthScreen mode="register" client={client} navigate={(path) => visited.push(path)} />);
  fill("owner@example.test", "correct-horse-battery");
  fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
  const instead = await screen.findByRole("link", { name: "Sign in instead" });
  assert.equal(instead.getAttribute("href"), "/sign-in");
  fireEvent.click(instead);
  assert.deepEqual(visited, ["/sign-in"]);
  cleanup();
  window.history.replaceState(null, "", "/sign-in");
  render(<AuthScreen mode="login" navigate={() => {}} />);
  assert.equal(screen.queryByText("Sign in to continue"), null);
});

test("a deep link whose query safeReturnTo strips still counts as a return target", async () => {
  const settings = `${PROJECT_PATH}/settings`;
  visit(`?returnTo=${encodeURIComponent(`${settings}?x=1`)}`);
  const visited: string[] = [];
  render(<AuthScreen mode="login" navigate={(path) => visited.push(path)} />);
  await screen.findByText("Sign in to continue");
  fireEvent.click(screen.getByRole("link", { name: "New to EditAgent? Sign up" }));
  assert.deepEqual(visited, [`/sign-up?returnTo=${encodeURIComponent(settings)}`]);
});

test("incorrect credentials and an unreachable service have distinct messages", async () => {
  let status = 401;
  const client = new SessionClient(async () =>
    status === 0
      ? Promise.reject(new TypeError("fetch failed"))
      : Response.json({ message: "detail" }, { status }),
  );
  render(<AuthScreen mode="login" client={client} navigate={() => {}} />);
  fill("owner@example.test", "correct-horse-battery");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() =>
    assert.equal(screen.getByRole("alert").textContent, "Email or password is incorrect."),
  );
  status = 0;
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() =>
    assert.notEqual(screen.getByRole("alert").textContent, "Email or password is incorrect."),
  );
  assert.equal(screen.queryByText(/detail/), null);
});

test("the password can be shown and hidden with a pressed toggle", () => {
  render(<AuthScreen mode="login" client={new SessionClient()} navigate={() => {}} />);
  const field = screen.getByLabelText("Password") as HTMLInputElement;
  const toggle = screen.getByRole("button", { name: "Show password" });
  assert.equal(field.type, "password");
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  fireEvent.click(toggle);
  assert.equal(field.type, "text");
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  fireEvent.click(toggle);
  assert.equal(field.type, "password");
});

test("email and password limits are enforced before submitting", () => {
  let calls = 0;
  const client = new SessionClient(async () => {
    calls += 1;
    return Response.json({});
  });
  render(<AuthScreen mode="register" client={client} navigate={() => {}} />);
  fill(`${"a".repeat(250)}@b.co`, "x".repeat(201));
  fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
  assert.equal(screen.getAllByRole("alert").length, 2);
  assert.equal(calls, 0);
});

test("sign-in links to recovery, and recovery says it is not available yet", () => {
  render(<AuthScreen mode="login" client={new SessionClient()} navigate={() => {}} />);
  assert.equal(
    screen.getByRole("link", { name: "Forgot your password?" }).getAttribute("href"),
    "/recovery",
  );
  cleanup();
  render(<RecoveryScreen />);
  assert.ok(screen.getByRole("heading", { level: 1, name: "Account recovery" }));
  assert.ok(
    screen.getByRole("status").textContent?.includes("Not available yet — contact support."),
  );
  assert.equal(
    screen.getByRole("link", { name: "Back to sign in" }).getAttribute("href"),
    "/sign-in",
  );
});

test("API messages are shown in Arabic when Arabic is selected", async () => {
  act(() => preferenceStore.setLanguage("ar"));
  const ar = messagesFor("ar");
  const client = new SessionClient(async () => Response.json({}, { status: 401 }));
  render(<AuthScreen mode="login" client={client} navigate={() => {}} />);
  fireEvent.change(screen.getByLabelText(ar.auth.email), {
    target: { value: "owner@example.test" },
  });
  fireEvent.change(screen.getByLabelText(ar.auth.password), {
    target: { value: "correct-horse-battery" },
  });
  fireEvent.click(screen.getByRole("button", { name: ar.auth.signIn }));
  await waitFor(() => assert.equal(screen.getByRole("alert").textContent, ar.auth.incorrect));
  assert.equal(document.documentElement.getAttribute("dir"), "rtl");
});
