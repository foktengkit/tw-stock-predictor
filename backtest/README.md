# Python 虛擬交易回測

把含 `Date`、`Close`、`Signal` 欄位的 DataFrame 丟進去，就會輸出文字報告。報告內容包括總報酬、年化報酬、夏普比率、最大回撤與發生時間、勝率與盈虧比，並附上「買進持有」對照。

```python
from tw_backtest import backtest, TaiwanCosts
result = backtest(df)                                         # 預設：訊號隔日收盤成交、台股成本
print(result.report())
backtest(df, costs=TaiwanCosts(sell_tax_rate=0.001))          # ETF 證交稅 0.1%
```

- 驗證測試：`python backtest/test_tw_backtest.py`
- 範例報告：`python backtest/tw_backtest.py`
