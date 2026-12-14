// Shared browser helpers: Entra SSO (MSAL) sign-in, authenticated fetch, env banner.
const MSAL_URL =
    "https://cdn.jsdelivr.net/npm/@azure/msal-browser@3.28.1/lib/msal-browser.min.js";

let msalApp = null;
let authConfig = null;
let account = null;

// Set when the user clicks Sign out, so the page that loads afterwards asks them to sign in
// again instead of silently starting a new session.
const SIGNED_OUT_KEY = "signedOut";

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = resolve;
        s.onerror = () => reject(new Error("Could not load " + src));
        document.head.appendChild(s);
    });
}

/**
 * @param {{ redirectPath?: string }} [options] The path Entra sends the user back to after
 *   sign-in. Defaults to the current page; a page whose path is not registered as a redirect
 *   URI in Entra passes one that is (e.g. "/admin").
 */
export async function initAuth({ redirectPath } = {}) {
    authConfig = await (await fetch("/api/auth/config")).json();
    if (authConfig.env && authConfig.env !== "prod") {
        const b = document.createElement("div");
        b.className = "env-banner";
        b.textContent =
            authConfig.env === "nonprod"
                ? "NON-PROD ENVIRONMENT — test data only"
                : "LOCAL DEV";
        document.body.prepend(b);
    }
    if (authConfig.devAuth) {
        const me = await api("/api/me");
        renderUserMenu(me.name || me.email, null);
        return;
    }
    if (!authConfig.clientId)
        throw new Error("SSO is not configured on the server.");
    await loadScript(MSAL_URL);
    msalApp = new msal.PublicClientApplication({
        auth: {
            clientId: authConfig.clientId,
            authority: `https://login.microsoftonline.com/${authConfig.tenantId}`,
            redirectUri:
                window.location.origin +
                (redirectPath ?? window.location.pathname),
        },
        cache: { cacheLocation: "sessionStorage" },
    });
    await msalApp.initialize();
    const result = await msalApp.handleRedirectPromise();
    account = result?.account || msalApp.getAllAccounts()[0] || null;
    if (!account) {
        if (sessionStorage.getItem(SIGNED_OUT_KEY)) {
            showSignedOutScreen();
            await new Promise(() => {}); // nothing loads until they sign in again
        }
        await msalApp.loginRedirect({ scopes: [authConfig.scope] });
        await new Promise(() => {}); // page navigates away
    }
    renderUserMenu(account.name || account.username, signOut);
}

async function signOut() {
    sessionStorage.setItem(SIGNED_OUT_KEY, "1");
    // Ends the Microsoft session too, then returns to this page (a registered redirect URI),
    // which shows the signed-out screen.
    await msalApp.logoutRedirect({
        account,
        postLogoutRedirectUri:
            window.location.origin + window.location.pathname,
    });
}

/** Signed-in user's name and a Sign out button, at the top right of the page header. */
function renderUserMenu(name, onSignOut) {
    const bar = document.querySelector("header.top .top-right");
    if (!bar || document.getElementById("userMenu")) return;
    const box = document.createElement("span");
    box.id = "userMenu";
    box.className = "user-menu";
    const who = document.createElement("span");
    who.className = "user-name";
    who.textContent = name;
    who.title = "Signed in as " + name;
    box.append(who);
    if (onSignOut) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn-secondary sign-out";
        btn.textContent = "Sign out";
        btn.onclick = () => {
            btn.disabled = true;
            onSignOut().catch(() => (btn.disabled = false));
        };
        box.append(btn);
    }
    bar.prepend(box);
}

/** Full-page notice shown after Sign out; the app stays hidden until they sign in again. */
function showSignedOutScreen() {
    document.body.replaceChildren();
    const wrap = document.createElement("main");
    wrap.className = "signed-out";
    const h = document.createElement("h1");
    h.textContent = "You have signed out";
    const p = document.createElement("p");
    p.textContent = "Sign in again to use the Technology Request form.";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Sign in";
    btn.onclick = async () => {
        btn.disabled = true;
        sessionStorage.removeItem(SIGNED_OUT_KEY);
        await msalApp.loginRedirect({ scopes: [authConfig.scope] });
    };
    wrap.append(h, p, btn);
    document.body.append(wrap);
}

async function getToken() {
    if (!msalApp) return null;
    try {
        return (
            await msalApp.acquireTokenSilent({
                scopes: [authConfig.scope],
                account,
            })
        ).accessToken;
    } catch {
        await msalApp.acquireTokenRedirect({
            scopes: [authConfig.scope],
            account,
        });
        await new Promise(() => {});
    }
}

export async function api(path, options = {}) {
    const token = await getToken();
    const res = await fetch(path, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
        throw Object.assign(
            new Error(data.error || `Request failed (${res.status})`),
            { data },
        );
    return data;
}
