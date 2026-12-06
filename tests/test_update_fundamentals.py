import json
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

# Add scripts to path
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

from update_fundamentals import (
    build_symbol_list,
    resolve_ticker,
    extract_fields,
    load_previous,
    FIELDS_TO_KEEP,
    NSE_OVERRIDES,
    BSE_FALLBACKS,
)


def test_build_symbol_list():
    symbols = build_symbol_list()
    assert len(symbols) <= 150
    assert "RELIANCE" in symbols
    assert "TCS" in symbols
    # NSE_OVERRIDES keys should be included
    assert "TATAMOTORS" in symbols
    assert "TMPV" in symbols
    # No duplicates
    assert len(symbols) == len(set(symbols))


def test_resolve_ticker_override():
    # Symbol in NSE_OVERRIDES
    candidates = resolve_ticker("TATAMOTORS")
    assert candidates[0] == "TMPV.NS"
    assert "TATAMOTORS.NS" in candidates
    assert "TATAMOTORS.BO" in candidates


def test_resolve_ticker_normal():
    # Symbol not in overrides
    candidates = resolve_ticker("RELIANCE")
    assert candidates[0] == "RELIANCE.NS"
    assert "RELIANCE.BO" in candidates


def test_resolve_ticker_bse_fallback():
    # Symbol with BSE fallback
    candidates = resolve_ticker("LTIM")
    assert candidates[0] == "LTIM.NS"
    assert "540005.BO" in candidates


def test_extract_fields_keeps_only_allowed():
    info = {
        "longName": "Test Company",
        "sector": "Technology",
        "marketCap": 1000000,
        "trailingPE": 25.5,
        "unwantedField": "should not appear",
        "anotherUnwanted": 123,
    }
    result = extract_fields(info)
    assert set(result.keys()) == set(FIELDS_TO_KEEP)
    assert result["longName"] == "Test Company"
    assert result["sector"] == "Technology"
    assert result["marketCap"] == 1000000
    assert result["trailingPE"] == 25.5
    # Unwanted fields not present
    assert "unwantedField" not in result
    assert "anotherUnwanted" not in result


def test_extract_fields_missing_becomes_none():
    info = {"longName": "Test"}
    result = extract_fields(info)
    assert result["longName"] == "Test"
    for field in FIELDS_TO_KEEP:
        if field != "longName":
            assert result[field] is None


def test_extract_fields_nan_becomes_none():
    info = {"longName": "Test", "trailingPE": float("nan"), "marketCap": float("nan")}
    result = extract_fields(info)
    assert result["longName"] == "Test"
    assert result["trailingPE"] is None
    assert result["marketCap"] is None


def test_load_previous_missing_file():
    result = load_previous("/nonexistent/path.json")
    assert result == {}


def test_load_previous_valid(tmp_path):
    data = {"generated_utc": "2024-01-01T00:00:00+00:00", "count": 1, "failed": [], "symbols": {"RELIANCE": {"longName": "Reliance"}}}
    p = tmp_path / "prev.json"
    p.write_text(json.dumps(data))
    result = load_previous(str(p))
    assert result == data


def test_load_previous_invalid_json(tmp_path):
    p = tmp_path / "bad.json"
    p.write_text("not json")
    result = load_previous(str(p))
    assert result == {}


@patch("update_fundamentals.yf.Ticker")
def test_fetch_info_with_retry_success(mock_ticker_class):
    from update_fundamentals import fetch_info_with_retry
    mock_ticker = MagicMock()
    mock_ticker.info = {"longName": "Test", "sector": "Tech"}
    mock_ticker_class.return_value = mock_ticker

    result = fetch_info_with_retry("TEST.NS")
    assert result == {"longName": "Test", "sector": "Tech"}
    assert mock_ticker_class.call_count == 1


@patch("update_fundamentals.yf.Ticker")
def test_fetch_info_with_retry_retry_once(mock_ticker_class):
    from update_fundamentals import fetch_info_with_retry
    mock_ticker = MagicMock()
    mock_ticker.info = {"longName": "Test"}
    # First call raises, second succeeds
    mock_ticker_class.side_effect = [Exception("rate limit"), mock_ticker]

    result = fetch_info_with_retry("TEST.NS")
    assert result == {"longName": "Test"}
    assert mock_ticker_class.call_count == 2


@patch("update_fundamentals.yf.Ticker")
def test_fetch_info_with_retry_both_fail(mock_ticker_class):
    from update_fundamentals import fetch_info_with_retry
    mock_ticker_class.side_effect = Exception("persistent error")

    result = fetch_info_with_retry("TEST.NS")
    assert result is None
    assert mock_ticker_class.call_count == 2


@patch("update_fundamentals.fetch_info_with_retry")
@patch("update_fundamentals.time.sleep")
def test_main_fallback_to_previous(mock_sleep, mock_fetch, tmp_path):
    from update_fundamentals import main
    import sys

    # Mock fetch to fail for RELIANCE
    mock_fetch.return_value = None

    # Create previous file
    prev_data = {
        "generated_utc": "2024-01-01T00:00:00+00:00",
        "count": 1,
        "failed": [],
        "symbols": {"RELIANCE": {"longName": "Reliance Industries", "sector": "Energy"}},
    }
    prev_file = tmp_path / "previous.json"
    prev_file.write_text(json.dumps(prev_data))

    out_file = tmp_path / "output.json"

    # Run with minimal symbols
    with patch("update_fundamentals.build_symbol_list", return_value=["RELIANCE"]):
        sys.argv = ["update_fundamentals.py", "--out", str(out_file), "--previous", str(prev_file)]
        main()

    # Check output uses previous data
    output = json.loads(out_file.read_text())
    assert output["symbols"]["RELIANCE"]["longName"] == "Reliance Industries"
    assert output["symbols"]["RELIANCE"]["sector"] == "Energy"
    assert "RELIANCE" in output["failed"]


@patch("update_fundamentals.fetch_info_with_retry")
@patch("update_fundamentals.time.sleep")
def test_main_exit_error_low_longname_no_previous(mock_sleep, mock_fetch, tmp_path):
    from update_fundamentals import main
    import sys

    # All fetches return data without longName
    mock_fetch.return_value = {"sector": "Tech"}  # no longName

    out_file = tmp_path / "output.json"

    with patch("update_fundamentals.build_symbol_list", return_value=["SYM1", "SYM2", "SYM3", "SYM4", "SYM5"]):
        sys.argv = ["update_fundamentals.py", "--out", str(out_file)]
        with pytest.raises(SystemExit) as exc:
            main()
        assert exc.value.code == 1
    # File should not be written
    assert not out_file.exists()


@patch("update_fundamentals.fetch_info_with_retry")
@patch("update_fundamentals.time.sleep")
def test_main_succeeds_with_previous_despite_low_longname(mock_sleep, mock_fetch, tmp_path):
    from update_fundamentals import main
    import sys

    # All fetches return data without longName
    mock_fetch.return_value = {"sector": "Tech"}

    # But previous has longName
    prev_data = {
        "generated_utc": "2024-01-01T00:00:00+00:00",
        "count": 5,
        "failed": [],
        "symbols": {f"SYM{i}": {"longName": f"Company {i}"} for i in range(1, 6)},
    }
    prev_file = tmp_path / "previous.json"
    prev_file.write_text(json.dumps(prev_data))

    out_file = tmp_path / "output.json"

    with patch("update_fundamentals.build_symbol_list", return_value=[f"SYM{i}" for i in range(1, 6)]):
        sys.argv = ["update_fundamentals.py", "--out", str(out_file), "--previous", str(prev_file)]
        main()  # Should not exit

    assert out_file.exists()
    output = json.loads(out_file.read_text())
    assert output["count"] == 5
