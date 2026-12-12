import type { RuleInfo } from "../types";
// Owned by the engine-core work: secret.* rules.

/** Shared first step: deleting a leaked key from the code does not make it safe again. */
const ROTATE_FIRST =
  "First, treat the key as stolen: revoke or rotate it at the provider, then update your app to use the new one. Deleting it from the code does not un-leak it, because anyone who already cloned, forked or scraped the repository still has it.";

const WHERE_TO_REVOKE =
  "Where to revoke: AWS keys in the IAM console under the user's security credentials; GitHub tokens in GitHub settings under Developer settings; Stripe keys in the Stripe Dashboard under Developers, API keys (use \"Roll key\"); OpenAI and Anthropic keys on the API keys page of their consoles; Google keys in Google Cloud console under APIs & Services, Credentials; Supabase service_role keys in the project's API settings (rotate the JWT secret); Slack tokens and webhooks in the Slack app's settings; database passwords by changing the database user's password.";

export const SECRET_RULES: RuleInfo[] = [
  {
    id: "secret.hardcoded",
    title: "Hardcoded secret",
    severity: "critical",
    family: "Secrets",
    cwe: "CWE-798",
    blastRadius:
      "Anyone who can read this repository can copy the key and use it as you: run up bills on your cloud or AI account, read or delete your users' data, send email or charge cards in your name.",
    why:
      "A credential is written directly into a file that is committed to git. Public repositories are scraped by bots within minutes of a push, and private ones leak through forks, logs and laptops. The key also stays in git history even after the line is removed.",
    fix:
      `${ROTATE_FIRST} Then move the value into an environment variable that is set on your server or hosting platform (for example in a local .env file that is listed in .gitignore), and read it with process.env on the server only. ${WHERE_TO_REVOKE}`,
  },
  {
    id: "secret.env-committed",
    title: ".env file with real values committed",
    severity: "high",
    family: "Secrets",
    cwe: "CWE-538",
    blastRadius:
      "Every credential in this file (database passwords, API keys, signing secrets) is readable by anyone with access to the repository, which usually means full access to your backend services.",
    why:
      ".env files exist to keep secrets out of source control, but this one was committed with real values. AI coding tools often create a .env and a commit without adding it to .gitignore first.",
    fix:
      `${ROTATE_FIRST} Then remove the file from git with "git rm --cached" on it, add .env and .env.* to .gitignore (keep a committed .env.example that contains only placeholder values), and set the real values on your hosting platform. ${WHERE_TO_REVOKE}`,
  },
  {
    id: "secret.client-exposed",
    title: "Secret exposed to the browser",
    severity: "high",
    family: "Secrets",
    cwe: "CWE-200",
    blastRadius:
      "Variables with a public prefix are copied into the JavaScript bundle that every visitor downloads, so anyone can open their browser's developer tools and read this secret.",
    why:
      "Frameworks only expose variables to client code when their name starts with NEXT_PUBLIC_, VITE_, REACT_APP_, EXPO_PUBLIC_ (and similar). Giving a secret, private key, password, token or service_role key such a name ships it to every user, no matter where the value is stored.",
    fix:
      `If a real value was ever deployed under this name, rotate it first: it has already been served to browsers. Then rename the variable without the public prefix, use it only in server code (an API route, server action or backend), and have the browser call that server code instead of the third-party service directly. For Supabase, browsers should only ever get the anon key and rely on Row Level Security; the service_role key belongs on the server.`,
  },
  {
    id: "secret.history",
    title: "Secret still in git history",
    severity: "critical",
    family: "Secrets",
    cwe: "CWE-540",
    blastRadius:
      "The secret was deleted from the code but is still in an old commit, so anyone who clones the repository can recover it with one git command and use it exactly as if it were still in the code.",
    why:
      "Removing a line in a new commit does not erase it from earlier commits. Secret-scanning bots specifically search commit history for keys that developers believe they have removed.",
    fix:
      `${ROTATE_FIRST} Rotating is the real fix and is enough on its own. Rewriting history (for example with git filter-repo) is optional clean-up and does not help once the commit has been public, because copies already exist. ${WHERE_TO_REVOKE}`,
  },
];
