// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @dev Test double for the SPACE ID Agent ID registry: tokenId = uint256(keccak256(label)).
contract MockAgentID {
    mapping(address => uint256) public balanceOf;
    mapping(uint256 => address) private _owners;

    function claim(address to, string calldata label) external {
        uint256 id = uint256(keccak256(bytes(label)));
        require(_owners[id] == address(0), "taken");
        _owners[id] = to;
        balanceOf[to] += 1;
    }

    function ownerOf(uint256 id) external view returns (address o) {
        o = _owners[id];
        require(o != address(0), "ERC721: invalid token ID");
    }
}
