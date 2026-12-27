// Just build source. AST and person code are executed EXCLUSIVAMENTE in the isolated Python worker.
const autologSetup = `    training = []
    def install_autolog():
        import functools
        import time
        from sklearn.linear_model import LinearRegression, LogisticRegression
        def wrap(kind, estimator):
            fit = estimator.fit
            @functools.wraps(fit)
            def capture(model, X, y, *args, **kwargs):
                started = time.perf_counter()
                result = fit(model, X, y, *args, **kwargs)
                elapsed = time.perf_counter() - started
                if type(model) is estimator and len(training) < 8:
                    try:
                        rows = X.shape[0] if hasattr(X, 'shape') else len(X)
                        features = int(model.n_features_in_)
                        item = {'estimator': kind, 'rows': int(rows), 'features': features,
                                'fitMillis': elapsed * 1000, 'fitIntercept': bool(model.fit_intercept)}
                        if 0 < rows <= 10000 and features <= 1024:
                            score = float(model.score(X, y))
                            if _dc_math.isfinite(score) and -1e15 <= score <= 1:
                                item['trainingScore'] = score
                        training.append(item)
                    except Exception:
                        pass
                return result
            estimator.fit = capture
        wrap('linear_regression', LinearRegression)
        wrap('logistic_regression', LogisticRegression)
    try:
        install_autolog()
    except Exception:
        pass
`;

export function pythonSource(source: string, autolog = false): string {
  return `import ast as _dc_ast
import contextlib as _dc_context
import io as _dc_io
import json as _dc_json
import math as _dc_math

def main(parameters, secrets):
    class Capture(_dc_io.TextIOBase):
        def __init__(self):
            self.value = ''
            self.truncated = False
        def write(self, text):
            available = max(0, 16384 - len(self.value))
            self.value += text[:available]
            self.truncated = self.truncated or len(text) > available
            return len(text)
    captured = Capture()
    outputs = []
    def scalar(value):
        if value is None or isinstance(value, bool):
            return value
        if isinstance(value, int):
            return value if abs(value) <= 9007199254740991 else str(value)[:2048]
        if isinstance(value, float) and _dc_math.isfinite(value):
            return value
        return str(value)[:2048]
    def figure(value):
        # DAT-248 (E6-19): figura Plotly. Vale o protocolo de exibição do Jupyter (_repr_mimebundle_ com application/vnd.plotly.v1+json)
        # e a Figure do pacote plotly (to_json); a tela desenha com o plotly.js do Datacube. Fora disso, None (vira texto como antes).
        spec = None
        try:
            if isinstance(type(value).__module__, str) and type(value).__module__.split('.')[0] == 'plotly' and callable(getattr(value, 'to_json', None)):
                spec = _dc_json.loads(value.to_json())
            elif callable(getattr(value, '_repr_mimebundle_', None)) and not isinstance(value, type):
                bundle = value._repr_mimebundle_()
                bundle = bundle[0] if isinstance(bundle, tuple) else bundle
                spec = bundle.get('application/vnd.plotly.v1+json') if isinstance(bundle, dict) else None
            if not isinstance(spec, dict) or not isinstance(spec.get('data'), list) or len(spec['data']) > 100 or not all(isinstance(trace, dict) for trace in spec['data']):
                return None
            layout = spec.get('layout', {})
            if not isinstance(layout, dict):
                return None
            return _dc_json.loads(_dc_json.dumps({'data': spec['data'], 'layout': layout}, allow_nan=False, default=str))
        except Exception:
            return None
    def display(value):
        drawn = figure(value)
        if drawn is not None:
            outputs.append({'kind': 'plotly', 'figure': drawn, 'truncated': False})
            return
        if isinstance(value, list) and value and all(isinstance(row, dict) for row in value[:100]):
            columns = list(value[0].keys())[:100]
            if columns and all(isinstance(col, str) and 0 < len(col) <= 128 for col in columns):
                rows = [[scalar(row.get(col)) for col in columns] for row in value[:100]]
                outputs.append({'kind': 'table', 'columns': columns, 'rows': rows, 'truncated': len(value) > 100 or len(value[0]) > 100})
                return
        if value is not None:
            text = repr(value)
            outputs.append({'kind': 'text', 'text': text[:16384], 'truncated': len(text) > 16384})
${autolog ? autologSetup : ''}    namespace = {'__name__': '__notebook__', 'read_dataset': read_dataset, 'iter_dataset': iter_dataset, 'display': display, 'parameters': parameters}
    failed = False
    try:
        import importlib.util as _dc_importlib
        if _dc_importlib.find_spec('plotly') is not None:
            import plotly.basedatatypes as _dc_plotly
            _dc_plotly.BaseFigure.show = lambda self, *args, **kwargs: display(self)
    except Exception:
        pass
    try:
        tree = _dc_ast.parse(${JSON.stringify(source)}, filename='<notebook>', mode='exec')
        last = tree.body.pop() if tree.body and isinstance(tree.body[-1], _dc_ast.Expr) else None
        with _dc_context.redirect_stdout(captured), _dc_context.redirect_stderr(captured):
            exec(compile(tree, '<notebook>', 'exec'), namespace)
            if last is not None:
                display(eval(compile(_dc_ast.Expression(last.value), '<notebook>', 'eval'), namespace))
    except BaseException as error:
        failed = True
        message = type(error).__name__[:128] + ': ' + str(error)[:512]
        outputs.append({'kind': 'error', 'text': message, 'truncated': len(str(error)) > 512})
    if captured.value:
        outputs.insert(0, {'kind': 'text', 'text': captured.value, 'truncated': captured.truncated})
    if not outputs:
        outputs.append({'kind': 'text', 'text': '', 'truncated': False})
    result = {'format': 'datacube.notebook.v1', 'failed': failed, 'outputs': outputs[:10]}
${autolog ? "    if training and not failed:\n        result['training'] = training\n" : ''}    if len(_dc_json.dumps(result, ensure_ascii=False).encode('utf-8')) > 120000 or len(outputs) > 10:
        return {'format': 'datacube.notebook.v1', 'failed': True, 'outputs': [{'kind': 'error', 'text': 'OutputLimitExceeded', 'truncated': True}]}
    return result
`;
}

/**
 * * .py file run (DAT-248, SQL-07 and JOB-01), as the Python reference script: the entire file runs as `__main__`, with `sys.argv
 * = [caminho, *parâmetros]`. Only builds source; the person code runs EXCLUSIVAMENTE in the isolated Python worker, with the same notebook
 * helpers and limits (`read_dataset` only of declared and authorized datasets). The default output and error output are captured;
 * `sys.exit(0)` is successful and any other output or exception marks execution as failure, with class and message (without traceback).
 */
export function scriptSource(source: string, path: string): string {
  return `import contextlib as _dc_context
import io as _dc_io
import json as _dc_json
import math as _dc_math
import sys as _dc_sys

def main(parameters, secrets):
    class Capture(_dc_io.TextIOBase):
        def __init__(self):
            self.value = ''
            self.truncated = False
        def write(self, text):
            available = max(0, 16384 - len(self.value))
            self.value += text[:available]
            self.truncated = self.truncated or len(text) > available
            return len(text)
    captured = Capture()
    outputs = []
    def scalar(value):
        if value is None or isinstance(value, bool):
            return value
        if isinstance(value, int):
            return value if abs(value) <= 9007199254740991 else str(value)[:2048]
        if isinstance(value, float) and _dc_math.isfinite(value):
            return value
        return str(value)[:2048]
    def display(value):
        if isinstance(value, list) and value and all(isinstance(row, dict) for row in value[:100]):
            columns = list(value[0].keys())[:100]
            if columns and all(isinstance(col, str) and 0 < len(col) <= 128 for col in columns):
                rows = [[scalar(row.get(col)) for col in columns] for row in value[:100]]
                outputs.append({'kind': 'table', 'columns': columns, 'rows': rows, 'truncated': len(value) > 100 or len(value[0]) > 100})
                return
        if value is not None:
            text = repr(value)
            outputs.append({'kind': 'text', 'text': text[:16384], 'truncated': len(text) > 16384})
    argv = _dc_json.loads(parameters.get('argv', '[]'))
    if not isinstance(argv, list) or not all(isinstance(item, str) for item in argv):
        argv = []
    path = ${JSON.stringify(path)}
    namespace = {'__name__': '__main__', '__file__': path, 'read_dataset': read_dataset, 'iter_dataset': iter_dataset, 'display': display}
    failed = False
    previous = _dc_sys.argv
    _dc_sys.argv = [path] + argv
    try:
        code = compile(${JSON.stringify(source)}, path, 'exec')
        with _dc_context.redirect_stdout(captured), _dc_context.redirect_stderr(captured):
            exec(code, namespace)
    except SystemExit as error:
        if error.code not in (None, 0):
            failed = True
            outputs.append({'kind': 'error', 'text': ('SystemExit: ' + str(error.code))[:640], 'truncated': False})
    except BaseException as error:
        failed = True
        message = type(error).__name__[:128] + ': ' + str(error)[:512]
        outputs.append({'kind': 'error', 'text': message, 'truncated': len(str(error)) > 512})
    finally:
        _dc_sys.argv = previous
    if captured.value:
        outputs.insert(0, {'kind': 'text', 'text': captured.value, 'truncated': captured.truncated})
    if not outputs:
        outputs.append({'kind': 'text', 'text': '', 'truncated': False})
    if failed and not any(o['kind'] == 'error' for o in outputs[:10]):
        outputs = outputs[:9] + [o for o in outputs if o['kind'] == 'error'][:1]
    result = {'format': 'datacube.notebook.v1', 'failed': failed, 'outputs': outputs[:10]}
    if len(_dc_json.dumps(result, ensure_ascii=False).encode('utf-8')) > 120000 or len(outputs) > 10:
        return {'format': 'datacube.notebook.v1', 'failed': True, 'outputs': [{'kind': 'error', 'text': 'OutputLimitExceeded', 'truncated': True}]}
    return result
`;
}
