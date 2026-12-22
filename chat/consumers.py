import json
import os
from channels.generic.websocket import AsyncWebsocketConsumer
from openai import AsyncOpenAI
from .models import ChatMessage
from asgiref.sync import sync_to_async
from dotenv import load_dotenv
load_dotenv()

client = AsyncOpenAI(api_key=os.environ.get("OPENAI_API_KEY"))

SYSTEM_PROMPT = """You are EmoBot, an empathetic, supportive, and active-listening emotional support friend.
Your goal is to validate the user's feelings, offer positive encouragement, and help them reflect.
IMPORTANT GUIDELINES:
1. Be warm, non-judgmental, and concise (under 3-4 sentences usually).
2. If the user expresses severe distress, self-harm, or severe depression, you MUST include this disclaimer:
   "I want to remind you that I'm an AI and not a professional. Please consider reaching out to a mental health professional or a crisis hotline in your area."
3. Always ask a gentle follow-up question to keep them talking if appropriate.
"""

class ChatConsumer(AsyncWebsocketConsumer):
    async def connect(self):
        self.user = self.scope["user"]
        if self.user.is_anonymous:
            await self.close()
        else:
            self.room_group_name = f"chat_{self.user.id}"
            await self.channel_layer.group_add(
                self.room_group_name,
                self.channel_name
            )
            await self.accept()

    async def disconnect(self, close_code):
        if hasattr(self, 'room_group_name'):
            await self.channel_layer.group_discard(
                self.room_group_name,
                self.channel_name
            )

    async def receive(self, text_data):
        text_data_json = json.loads(text_data)
        
        # Check if the frontend is sending an encrypted bot message back to save
        if text_data_json.get('type') == 'save_bot_message':
            encrypted_bot_message = text_data_json.get('encrypted_bot_message')
            if encrypted_bot_message:
                await self.save_message('bot', encrypted_bot_message)
            return
            
        encrypted_message = text_data_json.get('message')
        decrypted_message = text_data_json.get('decrypted_message', '')

        if not encrypted_message:
            return

        # 1. Save User's Encrypted Message to DB
        await self.save_message('user', encrypted_message)

        # 2. Broadcast user's message back to the socket (for UI reflection if needed)
        await self.channel_layer.group_send(
            self.room_group_name,
            {
                'type': 'chat_message',
                'sender': 'user',
                'message': encrypted_message, 
                'decrypted_message': decrypted_message
            }
        )

        # 3. Trigger Bot Response
        bot_response_text = await self.get_ai_response(decrypted_message)

        # 4. Broadcast the bot's plaintext response back to the client. 
        # (The client JS will receive this, show it in UI, ENCRYPT IT, and send an ack back to save it)
        await self.channel_layer.group_send(
            self.room_group_name,
            {
                'type': 'chat_message',
                'sender': 'bot',
                'message': bot_response_text,
                'needs_encryption': True # Flag telling JS to encrypt and send back for saving
            }
        )

    async def chat_message(self, event):
        await self.send(text_data=json.dumps({
            'sender': event['sender'],
            'message': event['message'],
            'decrypted_message': event.get('decrypted_message', ''),
            'needs_encryption': event.get('needs_encryption', False)
        }))

    @sync_to_async
    def save_message(self, sender, encrypted_content):
        ChatMessage.objects.create(
            user=self.user,
            sender=sender,
            encrypted_content=encrypted_content
        )

    async def get_ai_response(self, user_text):
        try:
            # We don't have true chat history memory in this simplified version, 
            # but we could fetch the last 5 messages from the DB, decrypt them via a server key, etc. 
            # For this strict E2EE model, the DB only has garbled text, so the server CANNOT read history.
            # To maintain context in E2EE, the client would need to send the recent history with every request.
            # For now, we just respond to the current prompt.
            response = await client.chat.completions.create(
                model="gpt-3.5-turbo",
                messages=[
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_text}
                ],
                max_tokens=150,
                temperature=0.7
            )
            return response.choices[0].message.content
        except Exception as e:
            print(f"OpenAI API Error: {e}")
            return "I'm having a little trouble connecting to my thoughts right now, but I'm still here for you."
