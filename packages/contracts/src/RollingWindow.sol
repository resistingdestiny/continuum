// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// @title RollingWindow
/// @notice Rolling 24 hour spend accounting in hourly buckets. Used by ContinuumVault for
/// dailyLimit and by ContinuumVaultDefi for each tokenDailyLimit.
/// @dev Granularity. Time is cut into clock hours (hour = block.timestamp / 1 hours). Spend
/// made during hour h stays counted through the end of hour h + 24 and is released at the
/// first second of hour h + 25. A spend made at time t is therefore counted for more than
/// 24 hours (24 hours plus 1 second when made in the last second of its hour) and at most
/// 25 hours (when made in the first second of its hour). The window errs on the safe side:
/// spend can stay counted up to 1 hour longer than 24 hours, never shorter.
///
/// Guarantee. For ANY interval of 24 hours (any start second, not only clock hours), the
/// sum of the spends accepted in that interval is <= the limit in force at the last of them.
/// Proof sketch: let the last spend in the interval be in hour H; the interval starts at or
/// after the start of hour H - 24, so every spend in it is still counted at that last spend,
/// whose check enforces total + amount <= limit.
///
/// Storage. A caller keeps a running `total` and the `lastHour` it was updated at, plus 25
/// buckets. Bucket h % 25 holds (h, amount) for the most recent hour h written to it.
/// Invariant: `total` equals the sum of the buckets whose hour lies in
/// [lastHour - 24, lastHour]. Moving from lastHour to a later hour subtracts the buckets
/// that expire on the way: at most 24 storage reads, and none when 25 or more hours have
/// passed (everything has expired). No unbounded loops; a spend in the same hour as the
/// previous one reads and writes only its own bucket.
library RollingWindow {
    /// @notice Bucket width.
    uint256 internal constant BUCKET_SECONDS = 1 hours;
    /// @notice Number of buckets: the current hour plus the previous 24.
    uint256 internal constant BUCKETS = 25;

    struct Bucket {
        uint64 hour;
        uint192 amount;
    }

    function currentHour() internal view returns (uint256) {
        return block.timestamp / BUCKET_SECONDS;
    }

    /// @dev Spend still counted at `hour`, given `total` as last stored at `lastHour`.
    /// `hour` is never below `lastHour` (block time does not go back); if it were, the
    /// stored total is returned unchanged, which only over-counts.
    function totalAt(Bucket[25] storage buckets, uint256 total, uint256 lastHour, uint256 hour)
        internal
        view
        returns (uint256)
    {
        if (total == 0 || hour <= lastHour) return total;
        if (hour - lastHour >= BUCKETS) return 0;
        for (uint256 k = lastHour + 1; k <= hour; ++k) {
            Bucket storage b = buckets[k % BUCKETS];
            // the bucket still holds hour k - 25, which leaves the window at hour k
            if (uint256(b.hour) + BUCKETS == k) total -= b.amount;
        }
        return total;
    }

    /// @dev Add `amount` to the bucket of `hour`. Use the same `hour` as the totalAt call the
    /// limit check used, then store that total + `amount` and `hour` as the new base. A bucket
    /// overwritten here holds hour - 25 or older, which totalAt has already dropped.
    function record(Bucket[25] storage buckets, uint256 hour, uint256 amount) internal {
        Bucket storage b = buckets[hour % BUCKETS];
        if (b.hour == hour) {
            b.amount = SafeCast.toUint192(uint256(b.amount) + amount);
        } else {
            b.hour = SafeCast.toUint64(hour);
            b.amount = SafeCast.toUint192(amount);
        }
    }
}
