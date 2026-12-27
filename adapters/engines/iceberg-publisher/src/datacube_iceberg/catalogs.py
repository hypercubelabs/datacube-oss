"""Iceberg REST (Polaris) catalogue from the engine point of view. The

engine never sends the commit: the catalog here saves the requirements and updates that PyIceberg would mount (`captured`) and the
Publisher in TypeScript (platform/storage) actually applies them, with the compare-and-swap of the `main` ref. That's why `commit_table`
doesn't talk to the server.
"""
import json
import os

from pyiceberg.catalog.rest import RestCatalog
from pyiceberg.table import CommitTableResponse


class CaptureCommits:
    """Mix for any catalog: `commit_table` guard (requirements, updates) instead of upload."""

    captured = None

    def commit_table(self, table, requirements, updates):
        self.captured = (list(requirements), list(updates))
        return CommitTableResponse(metadata=table.metadata, metadata_location=table.metadata_location)


class CapturingRestCatalog(CaptureCommits, RestCatalog):
    pass


class ConfigError(Exception):
    """A variable environment is missing or the credential file is unreadable (the text never cites values)."""


def _required(name):
    value = os.environ.get(name)
    if not value:
        raise ConfigError('defina %s' % name)
    return value


def rest_catalog_from_env():
    """Polaris catalog with temporary storage credentials from the catalogue itself (vended-credentials). Polaris

    credentials are in a JSON {clientId, clientSecret} (DATACUBE_POLARIS_CREDENTIAL_FILE); PyIceberg gets
    `clientId:clientSecret` only in memory. S3 is accessed with the credentials that Polaris delivers attached to the table.
    """
    endpoint = _required('DATACUBE_POLARIS_ENDPOINT').rstrip('/')
    catalog = os.environ.get('DATACUBE_POLARIS_CATALOG', 'datacube')
    try:
        with open(_required('DATACUBE_POLARIS_CREDENTIAL_FILE'), encoding='utf-8') as handle:
            credential = json.load(handle)
        secret = '%s:%s' % (credential['clientId'], credential['clientSecret'])
    except (OSError, ValueError, KeyError, TypeError):
        raise ConfigError('credencial do Polaris ilegível ou incompleta') from None
    properties = {
        'type': 'rest',
        'uri': endpoint + '/api/catalog',
        'warehouse': catalog,
        'credential': secret,
        'scope': 'PRINCIPAL_ROLE:ALL',
        'oauth2-server-uri': endpoint + '/api/catalog/v1/oauth/tokens',
        'header.X-Iceberg-Access-Delegation': 'vended-credentials',
        's3.endpoint': _required('DATACUBE_STORAGE_ENDPOINT'),
        's3.region': os.environ.get('DATACUBE_STORAGE_REGION', 'us-east-1'),
        's3.force-virtual-addressing': 'false',
    }
    return CapturingRestCatalog(catalog, **properties)
