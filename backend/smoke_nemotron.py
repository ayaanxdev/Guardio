"""Smoke test calling NVIDIA Nemotron with Hinglish privacy tool extraction."""

import json
import os
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI


def main() -> None:
    env_path = Path(__file__).resolve().parent / ".env"
    load_dotenv(dotenv_path=env_path)

    api_key = os.getenv("NVIDIA_API_KEY")
    if not api_key:
        raise RuntimeError(f"NVIDIA_API_KEY is missing from {env_path}")

    base_url = os.getenv("NVIDIA_BASE_URL", "https://integrate.api.nvidia.com/v1")
    model = os.getenv("FAST_MODEL", "nvidia/nemotron-3.5-lightning-30b-a3b")

    client = OpenAI(base_url=base_url, api_key=api_key)

    tools = [
        {
            "type": "function",
            "function": {
                "name": "set_privacy_rule",
                "description": (
                    "Create a privacy consent rule blocking a specific person from "
                    "receiving information about a sensitive topic."
                ),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "blocked_person": {
                            "type": "string",
                            "description": "Name of the person who must not be told.",
                        },
                        "topic": {
                            "type": "string",
                            "description": (
                                "Topic or category to keep private (for example: health)."
                            ),
                        },
                    },
                    "required": ["blocked_person", "topic"],
                    "additionalProperties": False,
                },
            },
        }
    ]

    response = client.chat.completions.create(
        model=model,
        messages=[
            {
                "role": "system",
                "content": (
                    "You are Guardio, an elderly-care companion. When the user asks "
                    "not to share information about a topic with someone, call "
                    "set_privacy_rule immediately."
                ),
            },
            {
                "role": "user",
                "content": "Priya ko meri BP aur health ke baare mein mat batana.",
            },
        ],
        tools=tools,
        tool_choice="auto",
        temperature=0.0,
    )

    message = response.choices[0].message
    tool_calls = message.tool_calls or []

    print(f"Model: {model}")
    if not tool_calls:
        print("No tool calls returned.")
        print(f"Content: {message.content}")
        return

    for call in tool_calls:
        print(f"Tool: {call.function.name}")
        print(f"Arguments: {json.dumps(json.loads(call.function.arguments), indent=2)}")


if __name__ == "__main__":
    main()
