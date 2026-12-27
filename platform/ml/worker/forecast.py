"""Fit and evaluate bounded univariate forecasts inside the Python worker."""

import datetime
import json
import math

UTC = datetime.timezone.utc
INTERVALS = {
    "hour": (datetime.timedelta(hours=1), 24),
    "day": (datetime.timedelta(days=1), 7),
    "week": (datetime.timedelta(weeks=1), 52),
}
MAX_POINTS = 20_000
MAX_SERIES = 25


def predict(history, horizon, method, season):
    if method == "last":
        return [history[-1]] * horizon
    if method == "drift":
        slope = (history[-1] - history[0]) / (len(history) - 1)
        return [history[-1] + slope * step for step in range(1, horizon + 1)]
    return [history[-season + step % season] for step in range(horizon)]


def average(values):
    return math.fsum(values) / len(values)


def fit(observations, interval, season, horizon):
    dates = sorted(observations)
    first, last = dates[0], dates[-1]
    if len(dates) < 6 or any((stamp - first) % interval for stamp in dates):
        raise ValueError("forecast_irregular_frequency")
    periods = (last - first) // interval + 1
    if periods > MAX_POINTS:
        raise ValueError("forecast_series_too_long")

    # Multiple observations per period are averaged. Fill missing points only
    # from earlier observations, so held-out periods cannot leak into training.
    history, actual = [], []
    for step in range(periods):
        stamp = first + step * interval
        sample = observations.get(stamp)
        history.append(average(sample) if sample else history[-1])
        actual.append(bool(sample))
    holdout = min(max(2, periods // 5), 24)
    train, validation = history[:-holdout], history[-holdout:]
    positions = [step for step in range(holdout) if actual[periods - holdout + step]]
    if not positions:
        raise ValueError("forecast_validation_missing")
    candidates = ["last", "drift"] + (["seasonal_last"] if len(train) >= season * 2 else [])
    scores = {}
    for method in candidates:
        values = predict(train, holdout, method, season)
        scores[method] = average([abs(validation[step] - values[step]) for step in positions])
    model = min(candidates, key=scores.get)
    estimates = predict(history, horizon, model, season)
    if not all(math.isfinite(value) for value in [*scores.values(), *estimates]):
        raise ValueError("forecast_nonfinite")
    return {
        "model": model,
        "mae": scores[model],
        "validationPoints": len(positions),
        "forecasts": [
            {"time": (last + (step + 1) * interval).isoformat().replace("+00:00", "Z"), "value": estimate}
            for step, estimate in enumerate(estimates)
        ],
    }


def main(parameters, _secrets):
    config = json.loads(parameters["config"])
    interval, season = INTERVALS[config["frequency"]]
    horizon = config["horizon"]
    if type(horizon) is not int or not 1 <= horizon <= 365:
        raise ValueError("forecast_horizon_invalid")
    series = {}
    for index, row in enumerate(read_dataset(config["dataset"])):
        if index >= MAX_POINTS:
            raise ValueError("forecast_input_limit")
        stamp, raw = row[config["timeColumn"]], row[config["targetColumn"]]
        if stamp is None or raw is None:
            continue
        if isinstance(stamp, datetime.date) and not isinstance(stamp, datetime.datetime):
            stamp = datetime.datetime.combine(stamp, datetime.time(), UTC)
        if not isinstance(stamp, datetime.datetime) or stamp.tzinfo is None:
            raise ValueError("forecast_timestamp_invalid")
        value = float(raw)
        if not math.isfinite(value):
            raise ValueError("forecast_nonfinite")
        group = tuple(row[column] for column in config["seriesColumns"])
        observations = series.setdefault(group, {})
        if len(series) > MAX_SERIES:
            raise ValueError("forecast_too_many_series")
        observations.setdefault(stamp.astimezone(UTC), []).append(value)
    if not series:
        raise ValueError("forecast_input_empty")
    return {"series": [
        {"identifiers": list(group), **fit(observations, interval, season, horizon)}
        for group, observations in series.items()
    ]}
