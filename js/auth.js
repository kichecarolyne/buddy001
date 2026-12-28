/* Buddy authentication helpers. Logout is idempotent: an already-missing
   Supabase session is treated as signed out, not as a fatal application error. */
(() => {
  const client = () => window.supabaseClient;
  let logoutPromise = null;

  window.BuddyAuth = {
    async session() {
      if (!client()) return null;
      const { data, error } = await client().auth.getSession();
      if (error) {
        // A missing session is a normal guest state, not an application failure.
        if (error.name === "AuthSessionMissingError" || /session missing/i.test(error.message || "")) return null;
        throw error;
      }
      return data?.session || null;
    },
    async requireLogin() {
      const s = await this.session();
      if (!s) {
        const next = encodeURIComponent(location.pathname + location.search);
        location.href = "/login.html?next=" + next;
        return null;
      }
      return s;
    },
    async register(email, password, name, username) {
      if (!client()) throw new Error("Supabase is not configured.");
      return client().auth.signUp({ email, password, options: { data: { full_name: name, username } } });
    },
    async login(email, password) {
      if (!client()) throw new Error("Supabase is not configured.");
      return client().auth.signInWithPassword({ email, password });
    },
    async resetPasswordForEmail(email) {
      if (!client()) throw new Error("Supabase is not configured.");
      const redirectTo = new URL("/reset-password.html", location.origin).toString();
      return client().auth.resetPasswordForEmail(email, { redirectTo });
    },
    async updatePassword(password) {
      if (!client()) throw new Error("Supabase is not configured.");
      return client().auth.updateUser({ password });
    },
    async logout() {
      // Prevent multiple rapid clicks from racing each other.
      if (logoutPromise) return logoutPromise;
      logoutPromise = (async () => {
        try {
          if (client()) {
            const { error } = await client().auth.signOut({ scope: "local" });
            if (error) {
              const isAlreadySignedOut = error.name === "AuthSessionMissingError" ||
                /session missing|no session/i.test(error.message || "");
              if (!isAlreadySignedOut) throw error;
            }
          }
        } catch (error) {
          // If Supabase reports that there is no session, complete local logout.
          const isAlreadySignedOut = error?.name === "AuthSessionMissingError" ||
            /session missing|no session/i.test(error?.message || "");
          if (!isAlreadySignedOut) {
            console.error("Buddy logout encountered an error:", error);
          }
        } finally {
          // Remove only this project's Supabase auth token; preserve other app data.
          try { localStorage.removeItem("sb-icoldbzydzxgpiobacbz-auth-token"); } catch (_) {}
          try { sessionStorage.removeItem("buddy_user"); } catch (_) {}
          // A public page is the correct destination for signed-out members.
          location.replace("/index.html");
        }
      })();
      return logoutPromise;
    }
  };
})();
