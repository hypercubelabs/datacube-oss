"""Adapter CLI. Run python -m datacube_iceberg stage|stage-lines|scan|rows < request.json.

`stage` reads and writes JSON. `scan` writes NDJSON with one TypedValue array per row. `rows` (DAT-38) normalizes a Parquet
sent by a person in compact NDJSON (rows.py) and does not need the catalog. Ambient Configuration (catalogs.py). Output code: 0 ok; 3 base different from expected (stdout brings current logical id); 4 attempt already prepared;
5 nonexistent snapshot; 6 Parquet file that does not match with the declared schema; 7 too large (line, column and bytes of Parquet,
scan reading limits, or process memory); 2 configuration; 1 any other failure. Messages never bring credentials. Memory: the adapter processes

user data and reads snapshots, so at the beginning the process limits the data itself (RLIMIT_DATA) to the DATACUBE_ADAPTER_MEMORY_BYTES
value when defined. The burst turns MemoryError and exits with code 7, instead of taking down the dispatcher.
"""
import json
import os
import sys

from .catalogs import ConfigError, rest_catalog_from_env
from .rows import iter_rows
from .scan import SnapshotNotFound, iter_scan
from .schema import OutputTooLarge, SchemaMismatch, UnsupportedType
from .stage import AttemptAlreadyStaged, BaseMismatch, stage


def limit_memory(environ=None):
    """Apply RLIMIT_DATA (process data: heap and saveable private mappings) to the DATACUBE_ADAPTER_MEMORY_BYTES value. Invalid value is configuration error."""
    value = (environ if environ is not None else os.environ).get('DATACUBE_ADAPTER_MEMORY_BYTES')
    if not value:
        return None
    try:
        wanted = int(value)
    except ValueError:
        raise ConfigError('DATACUBE_ADAPTER_MEMORY_BYTES precisa ser um inteiro') from None
    if wanted < 64 * 1024 * 1024:
        raise ConfigError('DATACUBE_ADAPTER_MEMORY_BYTES abaixo de 64 MiB')
    try:
        import resource
    except ImportError:  # without POSIX (Windows development): the Linux runner limit is what it is worth
        return None
    soft, hard = resource.getrlimit(resource.RLIMIT_DATA)
    wanted = wanted if hard == resource.RLIM_INFINITY else min(wanted, hard)
    resource.setrlimit(resource.RLIMIT_DATA, (wanted, hard))
    return wanted


def main(argv):
    if len(argv) != 2 or argv[1] not in ('stage', 'stage-lines', 'scan', 'rows'):
        sys.stderr.write('uso: python -m datacube_iceberg stage|stage-lines|scan|rows < pedido.json\n')
        return 2
    try:
        limit_memory()
        # `stage-lines` (DAT-345): the first line request and a line of data, read gradually.
        request = json.loads(sys.stdin.buffer.readline()) if argv[1] == 'stage-lines' else json.load(sys.stdin)
        if argv[1] == 'rows':
            # DAT-38: Standardizes the Parquet sent by a person. It does not speak to the catalog (and runs without the Polaris configuration).
            for line in iter_rows(request):
                sys.stdout.buffer.write(line)
            sys.stdout.flush()
            return 0
        catalog = rest_catalog_from_env()
        if argv[1] in ('stage', 'stage-lines'):
            lines = sys.stdin.buffer if argv[1] == 'stage-lines' else None
            json.dump(stage(catalog, request, lines), sys.stdout, ensure_ascii=False)
            sys.stdout.write('\n')
        else:
            for line in iter_scan(catalog, request):
                sys.stdout.buffer.write(line)
            sys.stdout.flush()
        return 0
    except (OutputTooLarge, MemoryError):
        json.dump({'error': 'too_large'}, sys.stderr)
        return 7
    except BaseMismatch as error:
        json.dump({'error': 'base_mismatch', 'currentSnapshotId': error.current}, sys.stdout)
        sys.stdout.write('\n')
        return 3
    except AttemptAlreadyStaged:
        json.dump({'error': 'attempt_already_staged'}, sys.stdout)
        sys.stdout.write('\n')
        return 4
    except SnapshotNotFound:
        json.dump({'error': 'snapshot_not_found'}, sys.stdout)
        sys.stdout.write('\n')
        return 5
    except SchemaMismatch:
        json.dump({'error': 'schema_mismatch'}, sys.stdout)
        sys.stdout.write('\n')
        return 6
    except ConfigError as error:
        sys.stderr.write('configuração: %s\n' % error)
        return 2
    except (UnsupportedType, ValueError, KeyError, TypeError) as error:
        sys.stderr.write('pedido inválido: %s: %s\n' % (type(error).__name__, error))
        return 1
    except Exception as error:  # noqa: BLE001 - qualquer outra falha vira código 1, sem detalhes que possam carregar segredos
        sys.stderr.write('falha: %s\n' % type(error).__name__)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv))
