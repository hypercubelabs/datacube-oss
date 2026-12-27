# Contributing to Datacube

## Project language

Use **English** for commit messages, pull request titles and descriptions, issue reports, code identifiers, comments, tests, documentation, release notes and screenshots. Write the English interface text first. Keep translations in the relevant locale resources.

## Add a language

The first two interface languages are English and Brazilian Portuguese. Contributions in other languages are welcome. Follow the [localization guide](./frontend/I18N.md#adding-a-language) to register a locale, translate the message catalog and check fallback behavior. Preserve interpolation variables, plural forms and keyboard shortcuts. Run `npm run test:i18n --prefix frontend` and review both themes in the new language.

## Report a problem

1. Check whether an issue already covers the behavior.
2. Describe what you expected and what happened. Include the operating system, CPU architecture and the version or commit you tested.
3. Give the shortest steps that reproduce the problem in a disposable workspace. The [sample collection](./examples/foundation/) provides fictional data.
4. Remove personal information, credentials, recovery keys and connection strings from logs and screenshots. Keep sensitive security reports out of public issues.

## Prepare a change

Create a branch from the current `main`. Keep the change focused and describe the behavior it affects. For example, a commit that fixes a CSV preview could be titled `Preserve decimal values in CSV previews`.

Follow [the development instructions](./README.md#development) to install dependencies and run the checks. Choose additional tests for the behavior you changed.

| Change | What to verify |
| --- | --- |
| Interface | Check both themes, keyboard navigation and narrow windows. Attach English screenshots using fictional data. |
| API | Validate the [contract](./contracts/v1/openapi.json) and the corresponding client behavior. |
| Database | Exercise migrations in a disposable PostgreSQL instance. Check access from separate workspaces. |
| Installer | Test the affected command in an isolated installation. Include the platform and Docker Compose version. |

## Open a pull request

Explain the user-visible change, how to reproduce it and what you tested. Mention any platform you could not verify. If a change affects stored data or configuration, describe the migration and how to recover the previous state.

[Return to the project](./README.md) · [Documentation](https://datacube.hypercubelabs.xyz/docs/)
