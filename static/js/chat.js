/**
 * EmoBot Chat Logic & End-to-End Encryption
 * Uses Web Crypto API for client-side AES-GCM encryption
 */

let dbKey = null;
let chatSocket = null;

// Generate or retrieve a consistent key for this user session
// In a real E2EE app, this key would be derived from a user password using PBKDF2 
// or stored locally. Here we generate a random key per browser session.
async function initCryptoKey() {
    const storedKey = sessionStorage.getItem('emobot_aes_key');
    if (storedKey) {
        // Import raw key from session storage
        const rawKey = Uint8Array.from(atob(storedKey), c => c.charCodeAt(0));
        dbKey = await crypto.subtle.importKey(
            "raw",
            rawKey,
            { name: "AES-GCM", length: 256 },
            true,
            ["encrypt", "decrypt"]
        );
    } else {
        // Generate new key
        dbKey = await crypto.subtle.generateKey(
            { name: "AES-GCM", length: 256 },
            true,
            ["encrypt", "decrypt"]
        );
        // Export to session storage so refresh doesn't break chat history
        const exported = await crypto.subtle.exportKey("raw", dbKey);
        const base64Key = btoa(String.fromCharCode.apply(null, new Uint8Array(exported)));
        sessionStorage.setItem('emobot_aes_key', base64Key);
    }
}

// Encrypt a plaintext string to Base64 (IV + Ciphertext)
async function encryptMessage(plaintext) {
    if (!dbKey) return plaintext;
    const encoder = new TextEncoder();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    
    const ciphertext = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: iv },
        dbKey,
        encoder.encode(plaintext)
    );
    
    // Concatenate IV + Ciphertext and convert to Base64
    const combined = new Uint8Array(iv.length + ciphertext.byteLength);
    combined.set(new Uint8Array(iv), 0);
    combined.set(new Uint8Array(ciphertext), iv.length);
    
    return btoa(String.fromCharCode.apply(null, combined));
}

// Decrypt Base64 back to plaintext string
async function decryptMessage(base64Ciphertext) {
    try {
        if (!dbKey) return base64Ciphertext;
        
        const rawData = Uint8Array.from(atob(base64Ciphertext), c => c.charCodeAt(0));
        const iv = rawData.slice(0, 12);
        const ciphertext = rawData.slice(12);
        
        const decryptedBuffer = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: iv },
            dbKey,
            ciphertext
        );
        
        return new TextDecoder().decode(decryptedBuffer);
    } catch (e) {
        console.error("Decryption failed", e);
        return "🔒 [Encrypted Message]";
    }
}

// Main initialization
document.addEventListener('DOMContentLoaded', async () => {
    await initCryptoKey();
    
    // Connect WebSocket
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    chatSocket = new WebSocket(`${protocol}//${window.location.host}/ws/chat/`);

    chatSocket.onopen = function(e) {
        console.log("WebSocket connected.");
    };

    chatSocket.onmessage = async function(e) {
        const data = JSON.parse(e.data);
        const { sender, message, decrypted_message, needs_encryption } = data;
        
        // Hide typing indicator if bot responded
        if (sender === 'bot') {
            document.getElementById('typing-indicator').style.display = 'none';
        }

        if (needs_encryption && sender === 'bot') {
            // The bot sent a plaintext response. We must display it, encrypt it, 
            // and tell the server to save the encrypted version in the DB.
            displayMessage(message, sender);
            const cipher = await encryptMessage(message);
            chatSocket.send(JSON.stringify({
                type: 'save_bot_message', // In a full version, consumers.py handles this action
                encrypted_bot_message: cipher
            }));
            return;
        }

        // Regular message receiving (e.g. historical load or user echo)
        // Here, `message` is the encrypted text. `decrypted_message` is the plaintext echoed back by the server.
        const textToDisplay = await decryptMessage(message);
        displayMessage(textToDisplay, sender);
    };

    chatSocket.onclose = function(e) {
        console.error('Chat socket closed unexpectedly');
    };

    // Chat form submission
    document.querySelector('#chat-form').onsubmit = async function(e) {
        e.preventDefault();
        const messageInputDom = document.querySelector('#chat-message-input');
        const message = messageInputDom.value.trim();
        if (!message) return;

        // Display user typing instantly locally? Or rely on ws response? 
        // We let the WS echo it back to guarantee delivery. BUT we need typing indicator.
        document.getElementById('typing-indicator').style.display = 'flex';
        messageInputDom.value = '';

        // 1. Encrypt message for the database
        const encryptedMessage = await encryptMessage(message);
        
        // 2. Send both (Plaintext for the LLM to read now, Cipher for the DB to store)
        // Note: Full E2EE prevents the server from reading plaintext. But since the LLM needs it to generate a response,
        // we send it, but the assumption in this architecture is the server ONLY persists the ciphertext to disk.
        chatSocket.send(JSON.stringify({
            'message': encryptedMessage,
            'decrypted_message': message // For the LLM
        }));
    };
});

function displayMessage(text, sender) {
    const chatLog = document.querySelector('#chat-log');
    
    const wrapper = document.createElement('div');
    wrapper.classList.add('message-wrapper', sender === 'user' ? 'user-wrapper' : 'bot-wrapper');
    
    const bubble = document.createElement('div');
    bubble.classList.add('message-bubble', sender === 'user' ? 'user-bubble' : 'bot-bubble');
    bubble.innerHTML = text.replace(/\n/g, '<br>');
    
    wrapper.appendChild(bubble);
    
    // Insert before typing indicator
    const typingIndicator = document.getElementById('typing-indicator');
    chatLog.insertBefore(wrapper, typingIndicator);
    
    // Scroll to bottom
    chatLog.scrollTop = chatLog.scrollHeight;
}
