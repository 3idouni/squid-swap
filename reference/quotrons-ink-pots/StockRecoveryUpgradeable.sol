// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

interface IERC20StockRecoveryUpgradeable {
    function transfer(address to, uint256 amount) external returns (bool);
}

/// @title StockRecoveryUpgradeable
/// @notice Proxy-safe twin of {StockRecovery}: identical semantics, but the
/// admin is set by an internal initializer instead of a constructor, because
/// an implementation's constructor writes to the implementation's storage,
/// never the proxy's. Kept as a separate file so the already-deployed
/// non-proxy contracts inheriting {StockRecovery} are untouched.
///
/// Disclosed, renounceable emergency escape hatch: a dedicated recoveryAdmin
/// — distinct from the owner, transferable to a multisig — may sweep ERC20
/// balances out of the inheriting contract. It reaches ONLY token balances.
/// `renounceRecovery` disables the power permanently and one-way.
abstract contract StockRecoveryUpgradeable {
    address public recoveryAdmin;
    bool public recoveryRenounced;

    event RecoveryAdminSet(address indexed admin);
    event RecoveryRenounced();
    event Recovered(address indexed token, address indexed to, uint256 amount);

    error NotRecoveryAdmin();
    error RecoveryDisabled();
    error RecoveryZeroAddress();
    error RecoveryTransferFailed();

    modifier onlyRecoveryAdmin() {
        if (msg.sender != recoveryAdmin) revert NotRecoveryAdmin();
        if (recoveryRenounced) revert RecoveryDisabled();
        _;
    }

    function __StockRecovery_init(address admin_) internal {
        if (admin_ == address(0)) revert RecoveryZeroAddress();
        recoveryAdmin = admin_;
        emit RecoveryAdminSet(admin_);
    }

    function setRecoveryAdmin(address admin_) external onlyRecoveryAdmin {
        if (admin_ == address(0)) revert RecoveryZeroAddress();
        recoveryAdmin = admin_;
        emit RecoveryAdminSet(admin_);
    }

    /// @notice One-way. After this, no recovery path exists, ever.
    function renounceRecovery() external onlyRecoveryAdmin {
        recoveryRenounced = true;
        recoveryAdmin = address(0);
        emit RecoveryRenounced();
    }

    function recover(address token, address to, uint256 amount) external onlyRecoveryAdmin {
        if (to == address(0)) revert RecoveryZeroAddress();
        (bool ok, bytes memory data) =
            token.call(abi.encodeCall(IERC20StockRecoveryUpgradeable.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert RecoveryTransferFailed();
        emit Recovered(token, to, amount);
    }

    uint256[48] private __gapRecovery;
}
