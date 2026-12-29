# Host your own copy

Use your own Convex account to keep control of the backup. Every person on the allowlist can see the same data.

## Start a deployment

Fork [the project on GitHub](https://github.com/waynesutton/lapis-sync), clone your fork and open its directory. With Node.js and npm installed, run these commands on your computer.

```sh
npm ci
npx convex login
npx convex dev --once --configure new --dev-deployment cloud --project lapis-sync
```

If configuration stops on missing variables, open the new deployment in the [Convex dashboard](https://dashboard.convex.dev/). Set `ALLOWED_EMAILS` to your own email. Keep credentials in Convex and leave them out of frontend variables.

## Google sign-in

Create a web OAuth client in Google Cloud. Append `/oauth/google/callback` to your Convex site origin ending in `.convex.site` for the redirect URI. Set `AUTH_GOOGLE_CLIENT_ID` and `AUTH_GOOGLE_CLIENT_SECRET` on the deployment. Set `SITE_URL` to the site origin you sign in from without a trailing slash.

## Password sign-in

For password-only access, set both Google credentials to `off`. Generate a private random code of at least 24 characters. Set it as `PASSWORD_SETUP_CODE` and set `ALLOW_PASSWORD_SIGNUP` to `true` for registration only.

## Upload the site

```sh
npx convex dev --once
npm run upload:dev
```

Open the URL printed by the upload. For password setup, create your account with the allowed address, setup code and a separate password. Immediately remove both registration variables in Convex. Set `VITE_PUBLIC_SITE_URL` to your site origin before building for a custom domain.

## File storage

Files go to Convex file storage with no extra setup. Cloudflare R2 and Amazon S3 are possible but not tested, and need code changes. See [file storage options](/docs/storage).

[Connect your Lapis](/docs/connect)
