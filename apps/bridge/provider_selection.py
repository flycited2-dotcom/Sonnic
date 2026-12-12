"""Explicit configuration only; never silently fall back to another provider."""
import os

from .openai_provider import OpenAIProvider, OpenAISettings
from .xai_provider import XAIProvider, XAISettings


def selected_provider():
    transport = os.getenv('SONNIC_DISPATCH_TRANSPORT', 'xai_api')
    if transport == 'openai_api':
        return transport, OpenAIProvider(OpenAISettings.from_env())
    if transport == 'xai_api':
        return transport, XAIProvider(XAISettings.from_env())
    raise ValueError('invalid_api_transport')
