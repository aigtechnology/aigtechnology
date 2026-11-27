# Firebase integration

Firebase is used for selected client-side authentication and data services. The browser configuration is public client configuration; it is not a substitute for server-side authorization.

## Security

Keep Firebase security rules restrictive and review them whenever a collection or workflow changes. Validate customer ownership and administrator permissions on the backend as well as in client rules. Never commit service-account files, private keys, admin SDK credentials, or deployment secrets.

## Deployment

Configure authorized domains and Firebase project settings in the Firebase console for each environment. Store server-side Firebase credentials only in the private deployment environment. Do not put them in frontend JavaScript or public repository files.
