import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Chat } from './pages/Chat';
import { chatService } from './services/chatService';

jest.mock('./context/AuthContext', () => ({
  useAuth: () => ({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    isDemoMode: true,
  }),
}));

jest.mock('./context/AppointmentContext', () => ({
  useAppointments: () => ({
    doctors: [
      {
        id: 'doc-1',
        name: 'Dr. Sarah Johnson, MD',
        specialty: 'General Physician',
        title: 'Demo',
        experienceYears: 10,
        rating: 4.9,
        reviewsCount: 10,
        image: '',
        availability: 'Today',
        languages: ['English'],
        fee: 49,
        education: 'Demo',
        hospital: 'Demo',
        about: 'Demo',
        availableSlots: [{ date: 'Today', times: ['2:30 PM'] }],
      },
    ],
  }),
}));

jest.mock('./services/chatService', () => ({
  chatService: {
    sendMessage: jest.fn(),
    uploadImage: jest.fn(),
    getHistory: jest.fn(),
  },
}));

describe('Chat AI Failure Safety Regression', () => {
  beforeAll(() => {
    window.HTMLElement.prototype.scrollIntoView = jest.fn();
  });

  test('renders explicit unavailable error state and never fabricates Low urgency on API failure', async () => {
    (chatService.sendMessage as jest.Mock).mockRejectedValueOnce(new Error('Network Error'));

    render(
      <MemoryRouter>
        <Chat />
      </MemoryRouter>
    );

    const input = screen.getByPlaceholderText(/Type your symptom/i);
    fireEvent.change(input, { target: { value: 'I have a mild fever' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(screen.getByText(/Clinical AI Service Unavailable/i)).toBeInTheDocument();
    });

    expect(screen.queryByText(/Low Urgency/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Primary Consideration/i)).not.toBeInTheDocument();
  });
});
