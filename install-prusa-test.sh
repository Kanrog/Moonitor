#!/bin/bash

# Moonitor - Prusa camera TEST version (work in progress)
#
# Installs the test version next to a normal Moonitor, without touching it:
# its own folder, its own background service and its own port.
# Run it again to update. Remove it with: --uninstall

set -e

BRANCH="prusa-camera"
PORT=3367
INSTALL_DIR="$HOME/Moonitor-prusa-test"
SERVICE="moonitor-prusa-test.service"
SERVICE_FILE="/etc/systemd/system/$SERVICE"
FEEDBACK_URL="https://github.com/Kanrog/Moonitor/issues"

# In a function, so nothing runs if the download is cut off halfway
main() {
    if [ "$1" = "--uninstall" ]; then
        echo "Removing the Moonitor Prusa test version..."
        sudo systemctl disable --now "$SERVICE" 2>/dev/null || true
        sudo rm -f "$SERVICE_FILE"
        sudo systemctl daemon-reload
        rm -rf "$INSTALL_DIR"
        echo -e "\e[1;32mRemoved.\e[0m Your normal Moonitor, Node.js and Git were left alone."
        return
    fi

    echo -e "\e[1;33mMoonitor Prusa camera test (work in progress)\e[0m"

    # 1. Node.js and Git
    if ! command -v node > /dev/null; then
        echo "Node.js not found. Installing Node.js 20.x..."
        curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
        sudo apt-get install -y nodejs
    fi
    if ! command -v git > /dev/null; then
        sudo apt-get install -y git
    fi
    if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 14 ]; then
        echo -e "\e[1;31mNode.js $(node -v) is too old. Moonitor needs version 14 or newer.\e[0m"
        exit 1
    fi
    if ! command -v npm > /dev/null; then
        echo -e "\e[1;31mnpm is missing. Install it (sudo apt-get install npm) and try again.\e[0m"
        exit 1
    fi

    # 2. The test version
    if [ -d "$INSTALL_DIR/.git" ]; then
        echo "Updating the test version..."
        git -C "$INSTALL_DIR" pull --ff-only
    else
        echo "Downloading the test version..."
        git clone --depth 1 --branch "$BRANCH" https://github.com/Kanrog/Moonitor.git "$INSTALL_DIR"
    fi
    cd "$INSTALL_DIR"
    npm install --omit=dev --no-audit --no-fund --no-package-lock

    # 3. The camera bridge
    bash install-prusa.sh

    # 4. Background service
    sudo tee "$SERVICE_FILE" > /dev/null << UNIT
[Unit]
Description=Moonitor Prusa camera test
After=network.target

[Service]
Type=simple
User=$(id -un)
WorkingDirectory=$INSTALL_DIR
Environment=PORT=$PORT
ExecStart=$(command -v node) server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
    sudo systemctl daemon-reload
    sudo systemctl enable "$SERVICE"
    sudo systemctl restart "$SERVICE"

    echo ""
    echo -e "\e[1;32mThe test version is running.\e[0m"
    echo -e "1. Open \e[1;36mhttp://$(hostname -I | awk '{print $1}'):$PORT\e[0m"
    echo "2. Choose 'Prusa (camera)' and enter the printer's IP and the camera's own IP."
    echo "3. Tell us how it went, also if it just works: $FEEDBACK_URL"
    echo ""
    echo "Log, useful if something fails:  sudo journalctl -u $SERVICE -n 50"
}

main "$@"
