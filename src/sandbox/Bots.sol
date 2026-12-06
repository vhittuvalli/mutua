// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title BotAccount
/// @notice Account code for one of the website sandbox's simulated members. It makes any call it's
///         asked to, so the target sees the bot's own address as `msg.sender`.
/// @dev Sandbox only: anyone can control it. It is never deployed to a public network.
contract BotAccount {
    function execute(address to, bytes calldata data) external returns (bool ok, bytes memory result) {
        return to.call(data);
    }
}

/// @title BotBatch
/// @notice Runs many bots' actions in one transaction, and many reads in one call. The sandbox's
///         in-browser EVM does a fixed, large amount of work per transaction, so this is what makes
///         simulating a year take seconds.
contract BotBatch {
    struct Action {
        address bot;
        address to;
        bytes data;
    }

    /// @dev Same shapes as Multicall3, so viem and wagmi can use this contract for batched reads.
    struct Call3 {
        address target;
        bool allowFailure;
        bytes callData;
    }

    struct Result {
        bool success;
        bytes returnData;
    }

    event ActionFailed(uint256 index, bytes reason);

    error CallFailed(uint256 index);

    /// @notice Run each action from its bot's address. A failed action is logged and skipped.
    function run(Action[] calldata actions) external {
        for (uint256 i; i < actions.length; i++) {
            (bool ok, bytes memory result) = BotAccount(actions[i].bot).execute(actions[i].to, actions[i].data);
            if (!ok) emit ActionFailed(i, result);
        }
    }

    function aggregate3(Call3[] calldata calls) external payable returns (Result[] memory results) {
        results = new Result[](calls.length);
        for (uint256 i; i < calls.length; i++) {
            (bool ok, bytes memory result) = calls[i].target.call(calls[i].callData);
            if (!ok && !calls[i].allowFailure) revert CallFailed(i);
            results[i] = Result(ok, result);
        }
    }
}
