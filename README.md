# AIG Technology

This repository contains the public website source and the server-side application used by AIG Technology.

## Repository safety

Production credentials, local environment files, database exports, logs, and deployment state are intentionally excluded from Git. Copy `backend/.env.example` into a private local configuration store and fill in values there; never commit the resulting file.

## Local development

The frontend is a static website. The backend is a Python application with database migrations. Use the project scripts and the backend dependency files for local setup. Production credentials and infrastructure settings must be supplied through the deployment environment.

## Public website pages

The source includes the storefront, product catalogue, checkout, customer account pages, service pages, and administrative frontend routes. Backend APIs remain responsible for validation, orders, inventory, payments, and notifications.

## Product imports

The product import template is provided for authorized catalogue administration. Do not place customer data or credentials in import files.

## License and contributions

This repository is maintained for AIG Technology. Contact the repository owner before redistributing the application or changing production integrations.
